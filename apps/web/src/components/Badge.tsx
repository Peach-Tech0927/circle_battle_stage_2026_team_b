import type { ReactNode } from "react";

// 状態や種類を伝える小さなラベル（「運営画面」「承認待ち」「取り消し」など）。
// 色だけで伝えないよう、必ず言葉を入れる。

type Tone = "key" | "neutral";

const tones: Record<Tone, string> = {
  key: "border-key-900 text-key-900",
  neutral: "border-solid-gray-600 text-solid-gray-800",
};

export function Badge({ tone = "key", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span
      className={`inline-block rounded-4 border bg-white px-2 py-0.5 text-oln-14B-100 whitespace-nowrap ${tones[tone]}`}
    >
      {children}
    </span>
  );
}
