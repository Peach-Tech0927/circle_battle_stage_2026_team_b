import type { ReactNode } from "react";

// 状態や種類を伝える小さなラベル（「運営画面」「承認待ち」「取り消し」など）。
// 色だけで伝えないよう、必ず言葉を入れる。色は状態の種類ごとに決めている。

export type BadgeTone =
  /** 目立たせたいもの（「あなた」「運営画面」など） */
  | "key"
  /** うまくいっている状態（募集中・完了） */
  | "success"
  /** 待っている状態（承認待ち） */
  | "waiting"
  /** もう入れない状態（満員） */
  | "full"
  /** 参加中など、自分が関わっていることを示す */
  | "outline"
  /** それ以外（募集終了・取り消しなど） */
  | "neutral";

const tones: Record<BadgeTone, string> = {
  key: "bg-pink-100 text-pink-800",
  success: "bg-mint-100 text-mint-700",
  waiting: "bg-butter-100 text-butter-800",
  full: "bg-amber-100 text-amber-800",
  outline: "bg-white text-ink ring-1 ring-ink ring-inset",
  neutral: "bg-sand-200 text-ink-muted",
};

export function Badge({ tone = "key", children }: { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-bold whitespace-nowrap ${tones[tone]}`}
    >
      {children}
    </span>
  );
}
