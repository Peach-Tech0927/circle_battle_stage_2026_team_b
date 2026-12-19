import { useCallback, useEffect, useState } from "react";
import { failureOf, type LoadFailure } from "./api";

export type LoadState<T> =
  | { status: "loading" }
  | { status: "error"; reason: LoadFailure }
  | { status: "ok"; data: T };

/**
 * 画面を開いたときに API から読み込む。load が変わったら（ランキングの期間を切り替えたなど）読み込み直す。
 * load は useCallback などで、中身が変わるときだけ作り直すこと（毎回作ると読み込みが止まらない）。
 * 結果は、どの load の何回目の読み込みかと一緒に持ち、いまの load と合わない結果は「読み込み中」として扱う。
 * こうすると、切り替えた直後に前の期間の一覧が一瞬出たり、遅れて届いた古い応答で上書きされたりしない。
 * version を変えたときも読み込み直す。画面の外のできごとで読み直したいとき（ホームのお祝いで、新しい出会いのポイントが届いたなど）に使う。
 * version だけが変わった読み直しのあいだは、前に読めた内容を出したままにする（「読み込み中」に戻すと、表示が替わって
 * 読み上げが鳴り、「もっと見る」で足した行やフォーカスも消えるため）。その読み直しが失敗したら、前の内容を残す。
 * load や attempt（retry）が変わったときは、今までどおり「読み込み中」に戻る
 */
export function useLoad<T>(
  load: () => Promise<T>,
  version = 0,
): { state: LoadState<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: () => Promise<T>;
    attempt: number;
    version: number;
    state: LoadState<T>;
  } | null>(null);

  useEffect(() => {
    let ignore = false;
    const sameSource = (prev: { load: () => Promise<T>; attempt: number }) =>
      prev.load === load && prev.attempt === attempt;
    load().then(
      (data) => {
        if (!ignore) setResult({ load, attempt, version, state: { status: "ok", data } });
      },
      (e: unknown) => {
        console.error("読み込みに失敗しました", e);
        if (!ignore) {
          // version だけを変えた読み直しの失敗なら、前に読めた内容を残す
          setResult((prev) =>
            prev !== null && sameSource(prev) && prev.state.status === "ok"
              ? prev
              : { load, attempt, version, state: { status: "error", reason: failureOf(e) } },
          );
        }
      },
    );
    return () => {
      ignore = true;
    };
  }, [load, attempt, version]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  if (result === null || result.load !== load || result.attempt !== attempt) {
    return { state: { status: "loading" }, retry };
  }
  // version だけが違う（読み直しの途中か、読み直しに失敗した）ときは、前に読めた内容なら出し続ける
  if (result.version === version || result.state.status === "ok") {
    return { state: result.state, retry };
  }
  return { state: { status: "loading" }, retry };
}
