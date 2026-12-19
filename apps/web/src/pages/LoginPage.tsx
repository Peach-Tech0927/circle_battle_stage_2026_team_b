import { APP_NAME, loginStartPath, safeNextPath } from "@app/shared";
import { Navigate, useSearchParams } from "react-router";
import { RATE_LIMITED_MESSAGE } from "../api";
import { useAuth } from "../auth";
import { ButtonAnchor } from "../components/Button";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";

/** 少し待てば直るかもしれない失敗に添える文 */
const RETRY_LATER = "時間をおいて再度お試しください。続く場合は運営に連絡してください。";

/**
 * API（apps/api/src/auth/routes.ts）が返す login_error ごとの文。利用者に向けて書く（設定の直し方は docs/development.md に書く）。
 * ここにない値は URL を書き換えれば誰でも入れられるので、値そのものは画面に出さない
 */
const LOGIN_ERRORS: Record<string, string> = {
  not_configured: `ログインの準備ができていません。${RETRY_LATER}`,
  denied: "GitHub の画面でログインがキャンセルされました。",
  invalid_state:
    "ログインの途中で時間が経ちすぎたか、別のタブから戻ってきました。もう一度お試しください。",
  github_failed: `GitHub からユーザー情報を取得できませんでした。${RETRY_LATER}`,
  server_error: `ログインの処理に失敗しました。${RETRY_LATER}`,
  disabled: "このアカウントは無効になっています。運営に連絡してください。",
  // ログインの開始・戻りを短いあいだに繰り返した（API のレート制限）。操作の結果の文（RATE_LIMITED_MESSAGE）とそろえる
  rate_limited: RATE_LIMITED_MESSAGE,
};

function loginErrorMessage(code: string): string {
  // "__proto__" のような値で壊れないよう、自分で定義したキーだけを見る
  return Object.hasOwn(LOGIN_ERRORS, code) ? (LOGIN_ERRORS[code] ?? RETRY_LATER) : RETRY_LATER;
}

export function LoginPage() {
  const { me } = useAuth();
  const [params] = useSearchParams();
  const loginError = params.get("login_error");
  // ログインのあとに戻る先。外のサイトなどを指す値は使わない（safeNextPath が null を返す）
  const next = safeNextPath(params.get("next"));

  // ログイン済みの人がこのページに来たら、戻り先かホームへ送る
  if (me) return <Navigate to={next ?? "/"} replace />;

  return (
    <div className="mx-auto flex w-full max-w-md flex-col items-center gap-6 rounded-[2rem] bg-white px-6 py-10 text-center shadow-soft sm:mt-8 sm:px-10">
      {/* 説明文にアプリ名があるので、ロゴは読み上げない */}
      <img src="/logo.png" alt="" width={96} height={96} className="size-24" />
      <PageTitle title="ログイン">
        {APP_NAME}は、GitHub のアカウントでログインして使います。
      </PageTitle>
      {loginError && (
        <div className="text-left">
          <Notice kind="error" title="ログインできませんでした">
            {loginErrorMessage(loginError)}
          </Notice>
        </div>
      )}
      {/* API へ移動するので、アプリ内リンクではなく普通のリンクにする。戻り先は API がもう一度確かめる */}
      <ButtonAnchor href={loginStartPath(next)} size="lg" className="w-full">
        GitHub でログイン
      </ButtonAnchor>
    </div>
  );
}
