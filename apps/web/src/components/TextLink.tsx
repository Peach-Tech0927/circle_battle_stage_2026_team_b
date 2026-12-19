import type { ComponentProps } from "react";
import { Link } from "react-router";
import { focusRing } from "./Button";

/** 文中のリンクの見た目。アプリの外へのリンク（お知らせの本文の URL）でも同じものを使う */
export const textLinkClass = `rounded-sm font-bold text-pink-700 underline decoration-pink-700 decoration-2 underline-offset-4 hover:text-pink-800 hover:decoration-pink-800 ${focusRing}`;

/**
 * 文章の中に置く、アプリ内のページへのリンク。
 * 色だけで見分けさせないよう、太字と、ピンクの下線を付ける
 */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return <Link className={[textLinkClass, className].filter(Boolean).join(" ")} {...props} />;
}
