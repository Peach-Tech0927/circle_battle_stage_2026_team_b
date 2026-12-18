import { APP_NAME } from "@app/shared";
import { type ReactNode, useEffect, useRef } from "react";

/** 直前に表示していたページの見出し。アプリを開いた直後は null */
let lastTitle: string | null = null;

/**
 * ページのいちばん上の見出しと、その説明。各ページの先頭に 1 つ置く。
 * ブラウザのタブの名前もここで決める。
 * ページを移動したときは見出しにフォーカスを移し、読み上げソフトの利用者にも切り替わりが伝わるようにする。
 * 見出しは押せるものではないので、フォーカスの枠は出さない。
 * hidden を付けると、見出しを画面には出さず、読み上げとタブの名前にだけ使う（ホームのように、見出しの代わりの大きな表示があるページ用）
 */
export function PageTitle({
  title,
  hidden = false,
  children,
}: {
  title: string;
  hidden?: boolean;
  children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    document.title = `${title} | ${APP_NAME}`;
    // アプリを開いた直後と、同じページのままのときは、フォーカスを動かさない
    const moved = lastTitle !== null && lastTitle !== title;
    lastTitle = title;
    if (moved) heading.current?.focus();
  }, [title]);

  if (hidden) {
    return (
      <h1 ref={heading} tabIndex={-1} className="sr-only">
        {title}
      </h1>
    );
  }
  return (
    <div>
      <h1
        ref={heading}
        tabIndex={-1}
        className="text-2xl font-black break-all text-ink outline-none sm:text-3xl"
      >
        {title}
      </h1>
      {children && <p className="mt-2 text-ink-muted">{children}</p>}
    </div>
  );
}
