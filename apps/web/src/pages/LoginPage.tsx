import { APP_NAME } from "@app/shared";
import { Navigate, useSearchParams } from "react-router";
import { useAuth } from "../auth";
import { ButtonAnchor } from "../components/Button";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";

const LOGIN_ERRORS: Record<string, string> = {
  not_configured:
    "GitHub ログインの設定がまだです。apps/web/.dev.vars に Client ID と Client Secret を入れてください。",
  denied: "GitHub の画面でログインがキャンセルされました。",
  invalid_state:
    "ログインの途中で時間が経ちすぎたか、別のタブから戻ってきました。もう一度お試しください。",
  github_failed:
    "GitHub からユーザー情報を取得できませんでした。Client ID と Client Secret を確かめてください。",
  server_error: "ログインの保存に失敗しました。もう一度お試しください。",
};

function loginErrorMessage(code: string): string {
  // "__proto__" のような値で壊れないよう、自分で定義したキーだけを見る
  return Object.hasOwn(LOGIN_ERRORS, code)
    ? (LOGIN_ERRORS[code] ?? "")
    : `原因を特定できませんでした（${code}）。`;
}

export function LoginPage() {
  const { me } = useAuth();
  const [params] = useSearchParams();
  const loginError = params.get("login_error");

  // ログイン済みの人がこのページに来たら、ホームへ送る
  if (me) return <Navigate to="/" replace />;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-6 rounded-[2rem] bg-white px-6 py-10 text-center shadow-soft sm:mt-8 sm:px-10">
      {/* 見出しにアプリ名があるので、ロゴは読み上げない */}
      <img src="/logo.png" alt="" width={96} height={96} className="size-24" />
      <PageTitle title="ログイン">
        {APP_NAME} は、GitHub のアカウントでログインして使います。
      </PageTitle>
      {loginError && (
        <div className="text-left">
          <Notice kind="error" title="ログインできませんでした">
            {loginErrorMessage(loginError)}
          </Notice>
        </div>
      )}
      {/* API へ移動するので、アプリ内リンクではなく普通のリンクにする */}
      <ButtonAnchor href="/api/auth/login" size="lg" className="w-full">
        GitHub でログイン
      </ButtonAnchor>
    </div>
  );
}
