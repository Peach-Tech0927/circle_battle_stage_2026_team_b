import { type ReactNode, useEffect, useId, useRef } from "react";
import { Button, focusRing } from "./Button";

/**
 * 取り消せない操作の前に出す、その場の確認（運営の非承認・承認の取り消し、メンバーの辞退）。
 *   - 開いたら問いかけの文にフォーカスを移す。確定のボタンに移すと、Enter を続けて押しただけで確定してしまうため
 *   - 囲みは role="group" にし、問いかけの文を名前にする。結果を知らせる role="status" の中には置かない
 *     （中のボタンまで読み上げの通知の対象になり、操作の場所として分かりにくいため）
 *   - Esc か「やめる」でやめる。やめたら、確認を開いたボタン（opener）へフォーカスを戻す
 * 確定のボタンは、操作の名前（「辞退を確定する」など）で何が起きるかが分かるようにする
 */
export function ConfirmAction({
  question,
  detail,
  confirmLabel,
  cancelLabel = "やめる",
  opener,
  busy = false,
  size = "sm",
  onConfirm,
  onCancel,
}: {
  question: string;
  detail?: ReactNode;
  confirmLabel: string;
  /** やめるボタンの文。既定は「やめる」 */
  cancelLabel?: string;
  /** 確認を開いたボタン。やめたときにフォーカスを戻す。確認のあいだも画面に残しておくこと */
  opener: HTMLElement | null;
  /** 応答を待っているあいだは確定のボタンを押せない見た目にする。送信の二重防止は呼び出し側で行う */
  busy?: boolean;
  size?: "sm" | "md";
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const questionId = useId();
  const questionRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    questionRef.current?.focus();
  }, []);

  function cancel() {
    opener?.focus();
    onCancel();
  }

  return (
    // Esc は中の文やボタンにフォーカスがあるときに押されるので、囲みで受け取る
    <div
      role="group"
      aria-labelledby={questionId}
      className="w-full rounded-12 border-[3px] border-key-900 bg-white p-4"
      onKeyDown={(e) => {
        if (e.key === "Escape") cancel();
      }}
    >
      <p
        id={questionId}
        ref={questionRef}
        tabIndex={-1}
        className={`rounded-4 text-std-17B-170 text-solid-gray-900 ${focusRing}`}
      >
        {question}
      </p>
      {detail && <div className="mt-1 text-std-16N-170 text-solid-gray-800">{detail}</div>}
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <Button variant="outline" size={size} onClick={onConfirm} aria-disabled={busy}>
          {confirmLabel}
        </Button>
        <Button variant="text" size={size} onClick={cancel}>
          {cancelLabel}
        </Button>
      </div>
    </div>
  );
}
