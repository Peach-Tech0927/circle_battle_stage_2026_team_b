import type { ComponentProps } from "react";
import { Link } from "react-router";
import { focusRing } from "./Button";

/** 文章や一覧の中に置く、アプリ内のページへのリンク（ユーザー名やタスク名など） */
export function TextLink({ className, ...props }: ComponentProps<typeof Link>) {
  return (
    <Link
      className={[
        `rounded-4 text-key-900 underline underline-offset-[calc(3/16*1rem)] hover:text-key-1000 hover:decoration-[calc(3/16*1rem)] active:text-key-1200 ${focusRing}`,
        className,
      ]
        .filter(Boolean)
        .join(" ")}
      {...props}
    />
  );
}
