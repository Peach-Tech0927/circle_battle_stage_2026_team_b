import type { ComponentProps } from "react";
import { Link } from "react-router";

// デジタル庁デザインシステムのボタンに沿った見た目。
// 塗り（solid）= いちばん大事な操作、アウトライン（outline）= その次、テキスト（text）= 補助的な操作。
// 塗りボタンは 1 画面に 1 つまでが目安。

type Variant = "solid" | "outline" | "text";
type Size = "lg" | "md" | "sm";

/** キーボード操作のときに出る枠。黄色と黒の二重で、どの背景でも見える */
export const focusRing =
  "focus-visible:outline-solid focus-visible:outline-4 focus-visible:outline-black focus-visible:outline-offset-[calc(2/16*1rem)] focus-visible:ring-[calc(2/16*1rem)] focus-visible:ring-yellow-300";

const base = `inline-flex cursor-pointer items-center justify-center text-center underline-offset-[calc(3/16*1rem)] ${focusRing}`;

const variants: Record<Variant, string> = {
  solid:
    "bg-key-900 text-white hover:bg-key-1000 hover:underline active:bg-key-1200 active:underline",
  outline:
    "border border-current bg-white text-key-900 hover:bg-key-200 hover:text-key-1000 hover:underline active:bg-key-300 active:text-key-1200 active:underline",
  text: "text-key-900 underline hover:bg-key-50 hover:text-key-1000 hover:decoration-[calc(3/16*1rem)] active:bg-key-100 active:text-key-1200 focus-visible:bg-yellow-300",
};

const sizes: Record<Size, string> = {
  lg: "min-h-14 min-w-[136px] rounded-8 px-4 py-3 text-oln-16B-100",
  md: "min-h-12 min-w-24 rounded-8 px-4 py-2 text-oln-16B-100",
  // 見た目は 36px だが、押せる範囲を上下に 5px ずつ広げて 44px 以上を確保する
  // （枠線つきのボタンは、枠線の内側が基準になるぶん 1px ずつ足りなくなるため、4px ではなく 5px）
  sm: "relative min-h-9 min-w-20 rounded-6 px-3 py-0.5 text-oln-16B-100 after:absolute after:inset-x-0 after:-inset-y-[5px]",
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
