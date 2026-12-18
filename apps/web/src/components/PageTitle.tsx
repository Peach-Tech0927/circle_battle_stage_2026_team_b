import { APP_NAME } from "@app/shared";
import { type ReactNode, useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { focusRing } from "./Button";

/** 直前に見出しを出したときの URL のパス。アプリを開いた直後は null */
let lastPathname: string | null = null;

/** テスト用。アプリを開き直した状態（直前のページがない状態）に戻す */
export function resetPageTitleForTest() {
  lastPathname = null;
}

/**
 * ページのいちばん上の見出しと、その説明。各ページの先頭に 1 つ置く。
 * ブラウザのタブの名前もここで決める。
 * ページを移動したときは見出しにフォーカスを移し、読み上げソフトの利用者にも切り替わりが伝わるようにする。
 * 移動したかどうかは URL のパスで決める。見出しの文で決めると、読み込みが終わって見出しが変わったとき
 * （「ユーザーのページ」→「◯◯ さんのページ」）にもフォーカスが動いてしまう。
 * クエリだけが変わったとき（ランキングの期間のタブ）も、同じページの中の切り替えなので動かさない
 */
export function PageTitle({ title, children }: { title: string; children?: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    document.title = `${title} | ${APP_NAME}`;
  }, [title]);

  useEffect(() => {
    // アプリを開いた直後と、同じページのままのときは、フォーカスを動かさない
    const moved = lastPathname !== null && lastPathname !== pathname;
    lastPathname = pathname;
    if (moved) heading.current?.focus();
  }, [pathname]);

  return (
    <div>
      <h1
        ref={heading}
        tabIndex={-1}
        className={`rounded-4 text-std-32B-150 wrap-anywhere text-solid-gray-900 ${focusRing}`}
      >
        {title}
      </h1>
      {children && <p className="mt-2 text-std-16N-170 text-solid-gray-800">{children}</p>}
    </div>
  );
}
