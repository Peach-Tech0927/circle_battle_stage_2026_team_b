import type { ReactNode } from "react";

// フォームの入力欄の枠と、エラーの扱い。タスクの作成（AdminTaskNewPage）、お知らせの作成・編集（AdminNotificationFormPage）、デバイスの登録（AdminDevicesPage）で同じものを使う。
// 入力欄そのものの見た目（inputClass・borderFor）は formStyles.ts、「残り◯文字」は RemainingCount.tsx にある。

/** 入力内容に誤りがあったときの、要約の本文 */
export const INVALID_INPUT_MESSAGE = "入力内容を確認してください";
/** 利用者には直しようがない失敗（通信の失敗、どの欄にも結び付かないエラーなど）の文 */
export const FAILED_MESSAGE = "処理に失敗しました。もう一度お試しください";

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
 * zod のエラー一覧から、項目ごとに最初の 1 つを取り出す。fieldNames は、画面に入力欄がある項目の名前。
 * 画面のどの欄にも結び付かないエラーがあれば hasOther が true になる（利用者には直しようがない）
 */
export function toFieldErrors<N extends string>(
  issues: readonly { path: readonly unknown[]; message: string }[],
  fieldNames: ReadonlySet<string>,
): { errors: Partial<Record<N, string>>; hasOther: boolean } {
  const errors: Partial<Record<N, string>> = {};
  let hasOther = false;
  for (const issue of issues) {
    const name = issue.path[0];
    if (typeof name === "string" && fieldNames.has(name)) {
      errors[name as N] ??= issue.message;
    } else {
      hasOther = true;
    }
  }
  return { errors, hasOther };
}

/** 動きを減らす設定（prefers-reduced-motion）なら、スクロールを一瞬で済ませる */
export function scrollBehavior(): ScrollBehavior {
  const reduce =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return reduce ? "auto" : "smooth";
}
