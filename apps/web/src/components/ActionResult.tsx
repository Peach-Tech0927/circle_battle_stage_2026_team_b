import { useEffect, useId, useRef } from "react";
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
 * 読み上げはフォーカスの移動の 1 つだけにする。囲みを role="group" にして結果の見出しを名前、本文を説明にし、
 * 中の Notice は live region にしない（live region を重ねると、通知とフォーカスの両方で二重に読まれるおそれがある）。
 * 401 のときは、ほかの画面と同じく、ログインし直す案内を出す
 */
export function ActionResult({ result }: { result: ActionResultValue | null }) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  useEffect(() => {
    if (result) box.current?.focus();
  }, [result]);
  if (!result) return null;
  // 本文のない結果では、説明を付けない（指す先がないため）
  const hasBody = result.kind === "unauthorized" || Boolean(result.message);
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="group"
      aria-labelledby={titleId}
      aria-describedby={hasBody ? bodyId : undefined}
      className={`rounded-2xl ${focusRing}`}
    >
      {result.kind === "unauthorized" ? (
        <SessionExpired live={false} titleId={titleId} bodyId={bodyId} />
      ) : (
        <Notice
          kind={result.kind}
          title={result.title}
          live={false}
          titleId={titleId}
          bodyId={bodyId}
        >
          {result.message}
        </Notice>
      )}
    </div>
  );
}
