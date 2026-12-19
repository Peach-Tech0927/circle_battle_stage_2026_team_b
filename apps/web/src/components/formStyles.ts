import { focusRing } from "./Button";

// 入力欄の見た目。タスクの作成（AdminTaskNewPage）、非承認の理由の入力（adminApproval.tsx）、デバイスの登録（AdminDevicesPage）で同じものを使う

/** 文字の入力欄（input・textarea）の形 */
export const inputClass = `w-full rounded-2xl border bg-white px-4 py-3 text-ink ${focusRing}`;

/** 入力欄の枠。エラーがあれば赤く太くする */
export function borderFor(error: string | undefined) {
  return error ? "border-2 border-red-700" : "border-sand-600 hover:border-ink";
}
