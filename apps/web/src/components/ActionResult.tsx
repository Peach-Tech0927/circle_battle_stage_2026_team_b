import { useEffect, useRef } from "react";
import { focusRing } from "./Button";
import { SessionExpired } from "./LoadState";
import { Notice } from "./Notice";

/** ボタンで行った操作の結果。unauthorized は、ログインの期限が切れていた（API が 401 を返した） */
export type ActionResultValue =
  | { kind: "success" | "error"; title: string; message?: string }
  | { kind: "unauthorized" };

/**
 * 操作の結果の表示。結果が出たらここへフォーカスを移す。
 * 操作すると押したボタンが消える（行が一覧から消える、「やります」が「判定をお願いする」に替わる）ので、
 * そのままではフォーカスが body に落ち、読み上げソフトやキーボードの利用者がページの先頭からやり直しになるため。
 * 401 のときは、ほかの画面と同じく、ログインし直す案内を出す
 */
export function ActionResult({ result }: { result: ActionResultValue | null }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result) box.current?.focus();
  }, [result]);
  if (!result) return null;
  return (
    <div ref={box} tabIndex={-1} className={`rounded-2xl ${focusRing}`}>
      {result.kind === "unauthorized" ? (
        <SessionExpired />
      ) : (
        <Notice kind={result.kind} title={result.title}>
          {result.message}
        </Notice>
      )}
    </div>
  );
}
