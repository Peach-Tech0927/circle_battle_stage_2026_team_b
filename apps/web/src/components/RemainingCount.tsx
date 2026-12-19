import { taskTextLength } from "@app/shared";

/**
 * 「残り◯文字」の表示。保存するときと同じく、改行をそろえ、前後の空白を取って NFC にしてからコードポイントで数える（taskTextLength）。
 * 打つたびに読み上げるとうるさいので live region にはせず、aria-describedby で入力欄に結び付ける（id は `${id}-count`）。
 * タスクの作成（AdminTaskNewPage）、非承認の理由の入力（adminApproval.tsx）、デバイスの登録（AdminDevicesPage）で使う
 */
export function RemainingCount({ id, value, max }: { id: string; value: string; max: number }) {
  const left = max - taskTextLength(value);
  return (
    <p
      id={`${id}-count`}
      className={`text-sm ${left < 0 ? "font-bold text-red-700" : "text-ink-muted"}`}
    >
      {left >= 0 ? `残り${left}文字` : `${-left}文字多すぎます`}
    </p>
  );
}
