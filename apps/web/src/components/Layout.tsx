import { APP_NAME } from "@app/shared";
import { useState } from "react";
import { Link, Outlet, useMatch, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { displayName } from "../format";
import { Avatar } from "./Avatar";
import { Badge } from "./Badge";
import { Button, focusRing } from "./Button";
import { Notice } from "./Notice";

// 全ページ共通の枠。上にヘッダー（ロゴ、ページへのリンク、ログイン中の人、画面の切り替え、ログアウト）を置く。

/** メンバー画面の主なページへのリンク 1 つ。いまのページはピンクで塗り、aria-current でも伝える */
function NavLink({ to, current, children }: { to: string; current: boolean; children: string }) {
  return (
    <li className="flex-1 sm:flex-none">
      <Link
        to={to}
        aria-current={current ? "page" : undefined}
        className={`flex min-h-11 items-center justify-center rounded-full px-5 text-sm whitespace-nowrap ${focusRing} ${
          current
            ? "bg-pink-300 font-bold text-pink-900"
            : "font-medium text-ink-muted hover:bg-sand-50 hover:text-ink"
        }`}
      >
        {children}
      </Link>
    </li>
  );
}

export function Layout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const [logoutError, setLogoutError] = useState<string | null>(null);
  // ページの出し分け（App.tsx）と同じ決まりで判定する
  const inAdmin = useMatch("/admin/*") !== null;
  const onTasks = useMatch("/tasks/*") !== null;
  const onRanking = useMatch("/ranking") !== null;
  const onMe = useMatch("/me") !== null;
  // 横にランキングなどを並べるページは広く、それ以外は読みやすい幅に絞る
  // （フックは毎回同じ順に呼ぶ必要があるので、|| でつながず先に呼んでおく）
  const onHome = useMatch("/") !== null;
  const onTaskList = useMatch("/tasks") !== null;
  const wide = onHome || onTaskList || onRanking;

  async function onLogout() {
    setLogoutError(null);
    try {
      await logout();
      navigate("/login");
    } catch (e) {
      setLogoutError(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div className="min-h-screen">
      <header className="mx-auto max-w-6xl px-4 pt-4 sm:px-8 sm:pt-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex items-center gap-2">
            <Link
              to="/"
              className={`flex items-center gap-2 rounded-full pr-2 text-lg font-black text-ink ${focusRing}`}
            >
              {/* 隣にアプリ名があるので、ロゴは読み上げない */}
              <img src="/logo.png" alt="" width={36} height={36} className="size-9" />
              {/* 狭い画面ではロゴだけを見せ、アプリ名は読み上げにだけ使う（ヘッダーを 2 段に収めるため） */}
              <span className="sr-only sm:not-sr-only">{APP_NAME}</span>
            </Link>
            {/* いま運営画面にいることを、色だけでなく言葉でも伝える */}
            {inAdmin && <Badge>運営画面</Badge>}
          </div>

          {/* メンバー画面の主なページへのリンク。運営画面では、運営用の操作の邪魔をしないよう出さない。
              狭い画面ではヘッダーの 2 段目に横いっぱいで並べる */}
          {me && !inAdmin && (
            <nav
              aria-label="メイン"
              className="order-last w-full sm:order-none sm:mx-auto sm:w-auto"
            >
              <ul className="flex gap-1 rounded-full bg-white p-1 shadow-soft">
                <NavLink to="/tasks" current={onTasks}>
                  タスク
                </NavLink>
                <NavLink to="/ranking" current={onRanking}>
                  ランキング
                </NavLink>
                <NavLink to="/me" current={onMe}>
                  マイページ
                </NavLink>
              </ul>
            </nav>
          )}

          {me && (
            <nav aria-label="アカウント" className="ml-auto flex items-center gap-1 sm:gap-2">
              {/* 運営の人にだけ、画面の切り替えを出す。本当の権限チェックは API 側で行っている */}
              {me.isAdmin && (
                <Link
                  to={inAdmin ? "/" : "/admin"}
                  className={`flex min-h-9 items-center rounded-full bg-pink-100 px-3.5 text-sm font-bold whitespace-nowrap text-pink-800 hover:bg-pink-200 ${focusRing}`}
                >
                  {inAdmin ? "メンバー画面へ" : "運営画面へ"}
                </Link>
              )}
              <span className="flex min-w-0 items-center gap-2 pl-1">
                <Avatar url={me.avatarUrl} name={displayName(me)} />
                {/* 狭い画面ではアイコンだけを見せ、名前は読み上げにだけ使う */}
                <span className="sr-only max-w-40 truncate text-sm font-bold md:not-sr-only">
                  {displayName(me)}
                </span>
                <span className="sr-only">としてログイン中</span>
              </span>
              <Button variant="text" size="sm" onClick={onLogout} className="min-w-0">
                ログアウト
              </Button>
            </nav>
          )}
        </div>
      </header>

      <main
        className={`mx-auto flex flex-col gap-6 px-4 pt-6 pb-16 sm:px-8 sm:pt-8 ${
          wide ? "max-w-6xl" : "max-w-3xl"
        }`}
      >
        {logoutError && (
          <Notice kind="error" title="ログアウトできませんでした">
            まだログインしたままです。もう一度お試しください。（{logoutError}）
          </Notice>
        )}
        <Outlet />
      </main>
    </div>
  );
}
