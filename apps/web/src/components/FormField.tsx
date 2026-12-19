import { taskTextLength } from "@app/shared";
import type { ReactNode } from "react";
import { focusRing } from "./Button";

// フォームの入力欄の部品。タスクの作成（AdminTaskNewPage）とデバイスの登録（AdminDevicesPage）で同じ見た目・同じ読み上げにする。

/** 文字の入力欄の見た目。枠の色は borderFor で、エラーがあるかどうかで変える */
export const inputClass = `w-full rounded-2xl border bg-white px-4 py-3 text-ink ${focusRing}`;

export function borderFor(error: string | undefined) {
  return error ? "border-2 border-red-700" : "border-sand-600 hover:border-ink";
}

/** 項目名の横に付ける「※必須 / 任意」の印 */
export function RequirementMark({ required = false }: { required?: boolean }) {
  return (
    <span
      className={`ml-2 rounded-full px-2 py-0.5 text-xs font-bold ${required ? "bg-red-50 text-red-700" : "bg-sand-100 text-ink-muted"}`}
    >
      {required ? "※必須" : "任意"}
    </span>
  );
}

/** ラベル・補足・エラーをまとめた入力欄の枠 */
export function Field({
  id,
  label,
  required,
  hint,
  error,
  count,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  /** 入力欄の下に出す「残り◯文字」（RemainingCount） */
  count?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <label htmlFor={id} className="font-bold text-ink">
        {label}
        <RequirementMark required={required} />
      </label>
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      )}
      {children}
      {count}
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold text-red-700">
          ＊{error}
        </p>
      )}
    </div>
  );
}

/** 入力欄に付ける aria 属性。補足・残りの文字数・エラーを読み上げソフトにも伝える */
export function describedBy(id: string, hint: boolean, error: string | undefined, count = false) {
  const ids = [hint && `${id}-hint`, count && `${id}-count`, error && `${id}-error`]
    .filter(Boolean)
    .join(" ");
  return { "aria-describedby": ids || undefined, "aria-invalid": error ? true : undefined };
}

/**
 * 「残り◯文字」の表示。保存するときと同じく、前後の空白を取って NFC にしてからコードポイントで数える（taskTextLength）。
 * 打つたびに読み上げるとうるさいので live region にはせず、aria-describedby で入力欄に結び付ける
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
