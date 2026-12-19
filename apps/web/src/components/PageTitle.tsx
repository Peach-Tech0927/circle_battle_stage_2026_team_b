import { APP_NAME } from "@app/shared";
import { type ReactNode, useEffect, useRef } from "react";
import { useLocation } from "react-router";

/** 直前に見出しを出したときの URL のパス。アプリを開いた直後は null */
let lastPathname: string | null = null;
/** 移動してきて見出しにフォーカスを移したページのパス */
let focusedPathname: string | null = null;

/** いま画面に出ている見出し（h1）。PageTitle が出たら入れ、外れたら（自分のままなら）消す */
let currentHeading: HTMLHeadingElement | null = null;

/**
 * いまのページの見出し（h1）へフォーカスを移す。見出しがなければ何もしない。
 * 「もう一度読み込む」のように、押したボタンが読み込み中の表示に替わって消える操作の前に呼ぶ
 * （そのままではフォーカスが body に落ちるため）。読み込み中と結果のあいだも同じ h1 が残る画面で使う。
 * ページを移ったときの決まり（lastPathname・focusedPathname）には触らない。
 * 画面は動かさない（preventScroll）。ページの下のほうの一覧をやり直したときに、表示が先頭へ飛ばないようにするため
 */
export function focusPageTitle() {
  currentHeading?.focus({ preventScroll: true });
}

/** テスト用。アプリを開き直した状態（直前のページがない状態）に戻す */
export function resetPageTitleForTest() {
  lastPathname = null;
  focusedPathname = null;
}

/**
 * ページのいちばん上の見出しと、その説明。各ページの先頭に 1 つ置く。
 * ブラウザのタブの名前もここで決める。
 * ページを移動したときは見出しにフォーカスを移し、読み上げソフトの利用者にも切り替わりが伝わるようにする。
 * 見出しは押せるものではないので、フォーカスの枠は出さない。
 * 移動したかどうかは URL のパスで決める。見出しの文で決めると、読み込みが終わって見出しが変わったとき
 * （「ユーザーのページ」→「◯◯ さんのページ」）にもフォーカスが動いてしまう。
 * クエリだけが変わったとき（ランキングの期間のタブ）も、同じページの中の切り替えなので動かさない。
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
  const { pathname } = useLocation();

  useEffect(() => {
    document.title = `${title} | ${APP_NAME}`;
  }, [title]);

  useEffect(() => {
    const el = heading.current;
    currentHeading = el;
    return () => {
      // 次のページの見出しが先に入っていたら、消さない
      if (currentHeading === el) currentHeading = null;
    };
  }, [hidden]);

  useEffect(() => {
    // アプリを開いた直後と、同じページのままのときは、フォーカスを動かさない
    const moved = lastPathname !== null && lastPathname !== pathname;
    lastPathname = pathname;
    if (moved) {
      focusedPathname = pathname;
      heading.current?.focus();
      return;
    }
    // 移動してきたページで、見出しが作り直された（読み込み中の見出しから「見つかりません」の見出しに替わった）とき。
    // フォーカスしていた前の見出しが消えて body に落ちているので、新しい見出しへ移す
    const active = document.activeElement;
    if (focusedPathname === pathname && (active === null || active === document.body)) {
      heading.current?.focus();
    }
  }, [pathname]);

  // フックはすべて呼んだあとで分ける（呼ぶ順を毎回同じにするため）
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
        className="text-2xl font-black wrap-anywhere text-ink outline-none sm:text-3xl"
      >
        {title}
      </h1>
      {children && <p className="mt-2 text-ink-muted">{children}</p>}
    </div>
  );
}
