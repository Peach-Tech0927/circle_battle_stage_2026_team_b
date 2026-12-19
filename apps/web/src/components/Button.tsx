import type { ComponentProps } from "react";
import { Link } from "react-router";

// ボタンの見た目。
// 塗り（solid）= いちばん大事な操作、アウトライン（outline）= その次、テキスト（text）= 補助的な操作。
// 塗りボタンは 1 画面に 1 つまでが目安。
// 危険（danger）= 確認の中の、取り消せない操作の確定ボタン（非承認・承認の取り消し・メンバーの無効化・出会いの取り消し）。ConfirmAction の danger で使う。

type Variant = "solid" | "outline" | "text" | "danger";
type Size = "lg" | "md" | "sm";

/** キーボード操作のときに出る枠。濃いピンクの線を、部品の外へ少し離して引く（枠が乗る cream・白・薄いピンクの上でコントラスト比 3 以上） */
export const focusRing =
  "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-pink-700";

const base = `inline-flex cursor-pointer items-center justify-center gap-2 rounded-full text-center font-bold transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${focusRing}`;

const variants: Record<Variant, string> = {
  solid: "bg-pink-300 text-pink-900 shadow-sm hover:bg-pink-400 active:bg-pink-400",
  outline:
    "bg-white text-ink shadow-sm ring-1 ring-sand-300 ring-inset hover:bg-sand-50 hover:ring-sand-500 active:bg-sand-100",
  text: "text-pink-700 hover:bg-pink-50 hover:text-pink-800 active:bg-pink-100",
  // 白い文字と red-700 の比は 6.57。テーマに red-700 より濃い赤はないので、色を足さず、乗せたときは明るさを落とす
  danger: "bg-red-700 text-white shadow-sm hover:brightness-90 active:brightness-90",
};

const sizes: Record<Size, string> = {
  lg: "min-h-14 min-w-[136px] px-8 py-3 text-lg",
  md: "min-h-12 min-w-24 px-6 py-2 text-base",
  // 見た目は 36px だが、押せる範囲を上下に 4px ずつ広げて 44px 以上を確保する
  sm: "relative min-h-9 min-w-20 px-4 py-1 text-sm after:absolute after:inset-x-0 after:-inset-y-1",
};

function classes(variant: Variant, size: Size, className?: string): string {
  return [base, variants[variant], sizes[size], className].filter(Boolean).join(" ");
}

type StyleProps = { variant?: Variant; size?: Size };

export function Button({
  variant = "solid",
  size = "md",
  className,
  ...props
}: StyleProps & ComponentProps<"button">) {
  return <button type="button" className={classes(variant, size, className)} {...props} />;
}

/** 見た目はボタンで、押すとアプリ内の別のページへ移動する */
export function ButtonLink({
  variant = "solid",
  size = "md",
  className,
  ...props
}: StyleProps & ComponentProps<typeof Link>) {
  return <Link className={classes(variant, size, className)} {...props} />;
}

/** 見た目はボタンで、押すとページ全体を読み込み直して移動する（GitHub ログインの開始など、API へ移動するとき用） */
export function ButtonAnchor({
  variant = "solid",
  size = "md",
  className,
  ...props
}: StyleProps & ComponentProps<"a">) {
  return <a className={classes(variant, size, className)} {...props} />;
}
