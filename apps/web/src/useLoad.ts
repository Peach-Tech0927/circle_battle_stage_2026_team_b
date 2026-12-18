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
 * こうすると、切り替えた直後に前の期間の一覧が一瞬出たり、遅れて届いた古い応答で上書きされたりしない
 */
export function useLoad<T>(load: () => Promise<T>): { state: LoadState<T>; retry: () => void } {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{
    load: () => Promise<T>;
    attempt: number;
    state: LoadState<T>;
  } | null>(null);

  useEffect(() => {
    let ignore = false;
    load().then(
      (data) => {
        if (!ignore) setResult({ load, attempt, state: { status: "ok", data } });
      },
      (e: unknown) => {
        console.error("読み込みに失敗しました", e);
        if (!ignore) setResult({ load, attempt, state: { status: "error", reason: failureOf(e) } });
      },
    );
    return () => {
      ignore = true;
    };
  }, [load, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const current = result && result.load === load && result.attempt === attempt;
  return { state: current ? result.state : { status: "loading" }, retry };
}
