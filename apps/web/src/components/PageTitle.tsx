import { APP_NAME } from "@app/shared";
import { type ReactNode, useEffect, useRef } from "react";
import { focusRing } from "./Button";

/** 直前に表示していたページの見出し。アプリを開いた直後は null */
let lastTitle: string | null = null;

/**
 * ページのいちばん上の見出しと、その説明。各ページの先頭に 1 つ置く。
 * ブラウザのタブの名前もここで決める。
 * ページを移動したときは見出しにフォーカスを移し、読み上げソフトの利用者にも切り替わりが伝わるようにする。
 */
export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = `${title} | ${APP_NAME}`;
    // アプリを開いた直後と、同じページのままのときは、フォーカスを動かさない
    const moved = lastTitle !== null && lastTitle !== title;
    lastTitle = title;
    if (moved) heading.current?.focus();
  }, [title]);

  return (
    <div>
      <h1
        ref={heading}
        tabIndex={-1}
        className={`rounded-4 text-std-32B-150 text-solid-gray-900 ${focusRing}`}
      >
        {title}
      </h1>
      {children && <p className="mt-2 text-std-16N-170 text-solid-gray-800">{children}</p>}
    </div>
  );
}
