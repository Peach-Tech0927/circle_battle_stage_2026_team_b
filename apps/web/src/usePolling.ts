import { useCallback, useEffect, useRef, useState } from "react";
import { failureOf, type LoadFailure } from "./api";
import type { LoadState } from "./useLoad";

/** 読み直す間隔。運営の出会いの画面とホームのお祝いで同じにする（docs/encounter-design.html の「画面」） */
export const POLL_INTERVAL_MS = 5000;

/**
 * 画面を開いているあいだ、数秒おきに API から読み直す。運営の出会いの画面と、ホームのお祝いで使う。
 *   - タブが裏に回っているあいだは止め、戻ったらすぐ読む（見ていない画面のために API を呼び続けないため）
 *   - 読み直しのあいだは、前に読んだ内容を出したままにする（読み込み中の表示に戻すと、画面がちらつくため）。
 *     一度読めたあとに失敗しても、前の内容のまま次の回を待つ。そのときの失敗の種類は failure で返す
 *     （ログインの期限が切れたまま、止まった内容を新しいものと思わせないよう、画面が案内を出せるようにする）
 *   - 遅れて届いた古い応答は捨てる。応答には始めた順の番号を付け、もう反映した番号より古いものと、
 *     refresh や fetcher の切り替えより前に始めたものは使わない
 *   - fetcher が変わったら（お祝いの「見た位置」が進んだなど）、前の fetcher の結果は「読み込み中」として扱い、すぐ読み直す
 * onUpdate は、応答を反映するたびに呼ぶ。届いた行を一覧に足す・新しい行があったら別の欄を読み直す、のように
 * 応答ごとに 1 回だけ行いたい処理に使う（data を effect で見張ると、描画のたびの比較が要るため）。
 * onUpdate の中で例外が起きても、読み込みの失敗にはしない（console.error に残し、読めた内容を出して読み直しも続ける）。
 * fetcher は useCallback などで、中身が変わるときだけ作り直すこと（useLoad と同じ）
 */
export function usePolling<T>(
  fetcher: () => Promise<T>,
  {
    intervalMs = POLL_INTERVAL_MS,
    onUpdate,
  }: { intervalMs?: number; onUpdate?: (data: T) => void } = {},
): { state: LoadState<T>; failure: LoadFailure | null; refresh: () => void } {
  const [result, setResult] = useState<{
    fetcher: () => Promise<T>;
    state: LoadState<T>;
    /** 一度読めたあとの、いちばん新しい読み直しの失敗。読み直しに成功したら null に戻す */
    failure: LoadFailure | null;
  } | null>(null);
  /** 始めた読み込みの数。応答がどの読み込みのものかを見分ける番号に使う */
  const started = useRef(0);
  /** 反映した応答のうち、いちばん新しい番号 */
  const applied = useRef(0);
  /** これより前の番号の応答は使わない（refresh や fetcher の切り替えより前に始めた読み込み） */
  const minAccepted = useRef(0);
  /** いまの effect の「すぐ読む」。refresh から呼ぶ */
  const pollNow = useRef<() => void>(() => {});
  // 最新の onUpdate を ref に持ち、onUpdate が変わっても読み直しの仕組みを作り直さない
  const onUpdateRef = useRef(onUpdate);
  useEffect(() => {
    onUpdateRef.current = onUpdate;
  });

  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function stopTimer() {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    }

    function schedule() {
      stopTimer();
      if (alive && document.visibilityState !== "hidden") {
        timer = setTimeout(() => void poll(false), intervalMs);
      }
    }

    /** 読み込む。fresh なら、これより前に始めた読み込みの応答を捨てる */
    async function poll(fresh: boolean) {
      stopTimer();
      const id = ++started.current;
      if (fresh) minAccepted.current = id;
      // try で囲むのは読み込みだけにする。onUpdate の中の例外を、読み込みの失敗として扱わないため
      let loaded: { ok: true; data: T } | { ok: false; reason: LoadFailure };
      try {
        loaded = { ok: true, data: await fetcher() };
      } catch (e) {
        console.error("読み直しに失敗しました", e);
        loaded = { ok: false, reason: failureOf(e) };
      }
      // 次の回を予約するのは、いちばん最後に始めた読み込みだけ（重なった読み込みが、それぞれ予約しないように）。
      // ログインの期限が切れていたら、読み直しても 401 が続くだけなので、次の回を予約しない（タブが戻ったら、また読む）
      const keepPolling = loaded.ok || loaded.reason !== "unauthorized";
      if (alive && id === started.current && keepPolling) schedule();

      if (!alive || id < minAccepted.current || id <= applied.current) return;
      applied.current = id;
      if (loaded.ok) {
        const { data } = loaded;
        // onUpdate は描き替えの前に呼ぶ（お祝いは、消える前のカードの中にフォーカスがあるかを見る）
        try {
          onUpdateRef.current?.(data);
        } catch (e) {
          // 画面側の処理の不具合。読めた内容はそのまま出し、読み直しも続ける
          console.error("読み直した内容の反映に失敗しました", e);
        }
        setResult({ fetcher, state: { status: "ok", data }, failure: null });
        return;
      }
      const { reason } = loaded;
      // 一度読めていれば、前の内容を出したまま次の回を待つ
      setResult((prev) =>
        prev && prev.fetcher === fetcher && prev.state.status === "ok"
          ? { ...prev, failure: reason }
          : { fetcher, state: { status: "error", reason }, failure: null },
      );
    }

    function onVisibilityChange() {
      if (document.visibilityState === "hidden") stopTimer();
      else void poll(false);
    }

    pollNow.current = () => void poll(true);
    // fetcher が変わったときも、前の fetcher で始めた読み込みの応答は使わない
    void poll(true);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      alive = false;
      stopTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [fetcher, intervalMs]);

  /**
   * すぐ読み直す。これより前に始めた読み込みの応答は捨てる（操作の結果を、操作の前の状態で上書きしないため）。
   * まだ一度も読めずにエラーを出しているとき（「もう一度読み込む」を押した）は、応答が来るまで「読み込み中」に戻す
   * （useLoad の retry と同じ）。一度読めていれば、前の内容を出したままにする
   */
  const refresh = useCallback(() => {
    setResult((prev) => (prev !== null && prev.state.status === "error" ? null : prev));
    pollNow.current();
  }, []);
  const current = result !== null && result.fetcher === fetcher;
  return current
    ? { state: result.state, failure: result.failure, refresh }
    : { state: { status: "loading" }, failure: null, refresh };
}
