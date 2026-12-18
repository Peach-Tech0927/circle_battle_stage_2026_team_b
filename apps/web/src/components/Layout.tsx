import { APP_NAME } from "@app/shared";
import { useState } from "react";
import { Link, Outlet, useMatch, useNavigate } from "react-router";
import { useAuth } from "../auth";
import { displayName } from "../format";
import { Button, ButtonLink, focusRing } from "./Button";
import { Notice } from "./Notice";

// 全ページ共通の枠。上にヘッダー（アプリ名、ページへのリンク、ログイン中の人、画面の切り替え、ログアウト）を置く。

export function Layout() {
  const { me, logout } = useAuth();
  const navigate = useNavigate();
  const [logoutError, setLogoutError] = useState<string | null>(null);
  // ページの出し分け（App.tsx）と同じ決まりで判定する
  const inAdmin = useMatch("/admin/*") !== null;
  const onTasks = useMatch("/tasks/*") !== null;
  const onRanking = useMatch("/ranking") !== null;
  const onMe = useMatch("/me") !== null;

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
    <div className="min-h-screen bg-white font-sans text-solid-gray-800">
      <header className="border-b border-solid-gray-420">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-6 gap-y-3 px-4 py-4">
          <div className="flex items-center gap-3">
            <Link
              to="/"
              className={`rounded-4 text-std-20B-150 text-solid-gray-900 hover:underline ${focusRing}`}
            >
              {APP_NAME}
            </Link>
            {/* いま運営画面にいることを、色だけでなく言葉でも伝える */}
            {inAdmin && (
              <span className="rounded-4 border border-key-900 px-2 py-0.5 text-oln-14B-100 text-key-900">
                運営画面
              </span>
            )}
          </div>

          {/* メンバー画面の主なページへのリンク。運営画面では、運営用の操作の邪魔をしないよう出さない */}
          {me && !inAdmin && (
            <nav aria-label="メイン" className="flex flex-wrap items-center gap-x-2 gap-y-3">
              <ButtonLink
                to="/tasks"
                variant="text"
                size="sm"
                aria-current={onTasks ? "page" : undefined}
              >
                タスク
              </ButtonLink>
              <ButtonLink
                to="/ranking"
                variant="text"
                size="sm"
                aria-current={onRanking ? "page" : undefined}
              >
                ランキング
              </ButtonLink>
              <ButtonLink
                to="/me"
                variant="text"
                size="sm"
                aria-current={onMe ? "page" : undefined}
              >
                マイページ
              </ButtonLink>
            </nav>
          )}

          {me && (
            <nav aria-label="アカウント" className="flex flex-wrap items-center gap-x-4 gap-y-3">
              <span className="min-w-0 text-std-16N-170 break-all">
                {displayName(me)}
                <span className="sr-only">としてログイン中</span>
              </span>
              {/* 運営の人にだけ、画面の切り替えを出す。本当の権限チェックは API 側で行っている */}
              {me.isAdmin &&
                (inAdmin ? (
                  <ButtonLink to="/" variant="outline" size="sm">
                    メンバー画面へ
                  </ButtonLink>
                ) : (
                  <ButtonLink to="/admin" variant="outline" size="sm">
                    運営画面へ
                  </ButtonLink>
                ))}
              <Button variant="text" size="sm" onClick={onLogout}>
                ログアウト
              </Button>
            </nav>
          )}
        </div>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-8 px-4 py-10">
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
