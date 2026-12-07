import {
  APP_NAME,
  type HealthResponse,
  healthResponseSchema,
  meResponseSchema,
  type User,
} from "@app/shared";
import { useEffect, useState } from "react";
import { client } from "./api";

type Health =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; data: HealthResponse }
  | { status: "error"; message: string };

/** undefined は「まだ確認中」、null は「未ログイン」 */
type Me = User | null | undefined;

const LOGIN_ERRORS: Record<string, string> = {
  not_configured: "GitHub ログインの設定がまだです。apps/web/.dev.vars に Client ID と Client Secret を入れてください。",
  denied: "GitHub の画面でログインがキャンセルされました。",
  invalid_state: "ログインの途中で時間が経ちすぎたか、別のタブから戻ってきました。もう一度お試しください。",
  github_failed: "GitHub からユーザー情報を取得できませんでした。Client ID と Client Secret を確かめてください。",
  server_error: "ログインの保存に失敗しました。もう一度お試しください。",
};

function loginErrorMessage(code: string): string {
  // "__proto__" のような値で壊れないよう、自分で定義したキーだけを見る
  return Object.hasOwn(LOGIN_ERRORS, code) ? (LOGIN_ERRORS[code] ?? "") : `ログインに失敗しました（${code}）。`;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// 雛形の確認用の画面。ログインと、画面 → API → DB のつながりを確かめるだけ。
export function App() {
  const [me, setMe] = useState<Me>(undefined);
  const [health, setHealth] = useState<Health>({ status: "idle" });
  const [adminResult, setAdminResult] = useState<string | null>(null);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const loginError = new URLSearchParams(window.location.search).get("login_error");

  useEffect(() => {
    client.api.auth.me
      .$get()
      .then(async (res) => setMe(meResponseSchema.parse(await res.json()).user))
      .catch(() => setMe(null));
  }, []);

  async function logout() {
    setLogoutError(null);
    try {
      const res = await client.api.auth.logout.$post();
      // 失敗したのに「ログアウトした」ように見せない
      if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
      setMe(null);
      setAdminResult(null);
    } catch (e) {
      setLogoutError(`ログアウトできませんでした（${errorMessage(e)}）。まだログインしたままです。`);
    }
  }

  async function checkHealth() {
    setHealth({ status: "loading" });
    try {
      const res = await client.api.health.$post();
      if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
      setHealth({ status: "ok", data: healthResponseSchema.parse(await res.json()) });
    } catch (e) {
      setHealth({ status: "error", message: errorMessage(e) });
    }
  }

  async function checkAdmin() {
    const res = await client.api.admin.ping.$get();
    setAdminResult(res.ok ? "運営用の API を呼べました。" : `運営用の API は ${res.status} で断られました。`);
  }

  return (
    <main>
      <h1>{APP_NAME}</h1>
      <p>雛形の確認用ページです。</p>

      <section>
        <h2>ログイン</h2>
        {loginError && (
          <p role="alert">{loginErrorMessage(loginError)}</p>
        )}
        {me === undefined && <p>確認中…</p>}
        {me === null && (
          <p>
            ログインしていません。 <a href="/api/auth/login">GitHub でログイン</a>
          </p>
        )}
        {me && (
          <>
            <p>
              {me.name ?? me.githubUsername}（@{me.githubUsername}）としてログイン中です。権限: {me.isAdmin ? "運営" : "メンバー"}
            </p>
            <button type="button" onClick={logout}>
              ログアウト
            </button>{" "}
            <button type="button" onClick={checkAdmin}>
              運営用の API を呼んでみる
            </button>
            {adminResult && <p>{adminResult}</p>}
            {logoutError && <p role="alert">{logoutError}</p>}
          </>
        )}
      </section>

      <section>
        <h2>DB との接続</h2>
        <p>ボタンを押すと、API 経由で DB に 1 行書き込み、件数を読み出します。</p>
        <button type="button" onClick={checkHealth} disabled={health.status === "loading"}>
          接続を確認する
        </button>
        {health.status === "loading" && <p>確認中…</p>}
        {health.status === "ok" && (
          <p>
            つながっています。これまでの確認回数: {health.data.count} 回（{health.data.checkedAt}）
          </p>
        )}
        {health.status === "error" && <p role="alert">失敗しました: {health.message}</p>}
      </section>
    </main>
  );
}
