import { type MeResponse, safeNextPath, sanitizeProfileName } from "@app/shared";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { notifications, users, type UserRow } from "../db/schema";
import type { AppEnv } from "../env";
import { pkceChallenge, randomToken, safeEqual } from "./crypto";
import { endAllSessions, endSession, isSecure, requireUser, startSession } from "./session";

// GitHub でのログイン（OAuth + PKCE）。流れ:
//   1. GET /api/auth/login    … state と PKCE の verifier を Cookie に入れ、GitHub の同意画面へ送る。
//                                ?next= があれば、検証してから別の Cookie に入れる（ログインのあとに戻る先）
//   2. GET /api/auth/callback … state を確かめ、GitHub のユーザー情報を取り、users に保存する。
//                                無効な人はセッションを作らずにログインページへ戻す。
//                                成功したらセッションを作り、戻り先（検証し直したもの）か / へ移す
// 失敗はどれも /login?login_error=<理由> へ戻す。理由の文は画面（apps/web/src/pages/LoginPage.tsx）で決める。

/** GitHub との通信を待つ上限 */
const GITHUB_TIMEOUT_MS = 10_000;

/** ログインの途中だけ使う Cookie の共通の設定。/api/auth の中でしか送らせない */
const TX_PATH = "/api/auth";
const TX_SECONDS = 60 * 10;

/** state と PKCE の verifier を "<state>.<verifier>" の形で入れる Cookie */
const TX_COOKIE = "oauth_tx";
/**
 * ログインのあとに戻る先を入れる Cookie。TX_COOKIE とは分ける（あちらは "." で区切って読むので、値を足すと壊れる）。
 * GitHub に渡す redirect_uri や state には入れない
 */
const NEXT_COOKIE = "oauth_next";

/** ログイン画面に返すエラーの理由。画面の LoginPage.tsx の文と対応させる */
type LoginError =
  | "not_configured"
  | "denied"
  | "invalid_state"
  | "github_failed"
  | "server_error"
  | "disabled"
  /** ログインの開始・戻りの回数が多すぎる（src/rate-limit.ts の authRateLimit） */
  | "rate_limited";

/** GitHub の API が返すユーザー情報（項目名は GitHub のもの。login がユーザー名） */
type GitHubUser = { id: number; login: string; name: string | null; avatar_url: string | null };

function callbackUrl(requestUrl: string): string {
  return `${new URL(requestUrl).origin}/api/auth/callback`;
}

export function loginErrorRedirect(c: Context<AppEnv>, error: LoginError) {
  return c.redirect(`/login?login_error=${error}`);
}

/** ログインの途中だけ使う Cookie を入れる。HttpOnly・SameSite=Lax・https なら Secure（セッションの Cookie と同じ） */
function setTxCookie(c: Context<AppEnv>, name: string, value: string) {
  setCookie(c, name, value, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: "Lax",
    path: TX_PATH,
    maxAge: TX_SECONDS,
  });
}

function deleteTxCookie(c: Context<AppEnv>, name: string) {
  deleteCookie(c, name, { path: TX_PATH, secure: isSecure(c) });
}

/** ログインの途中だけ使う 2 つの Cookie（state と戻り先）を消す。戻りの処理と、戻りをレート制限で止めたとき（src/rate-limit.ts）に使う */
export function clearLoginTxCookies(c: Context<AppEnv>) {
  deleteTxCookie(c, TX_COOKIE);
  deleteTxCookie(c, NEXT_COOKIE);
}

/**
 * ADMIN_GITHUB_IDS（カンマ区切りの GitHub の数値 ID）を読む。
 * Number() は "1e3"・"0x10"・"1.0" なども数として読んでしまうので、前後の空白を除いたうえで、
 * 半角の数字だけの値を採る。0 と、桁が多すぎて正確に表せない値も採らない
 */
export function adminIds(raw: string | undefined): Set<number> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => /^\d+$/.test(s))
      .map(Number)
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
}

export function toPublicUser(user: UserRow): NonNullable<MeResponse["user"]> {
  return {
    id: user.id,
    githubUsername: user.githubUsername,
    name: user.name,
    avatarUrl: user.avatarUrl,
    isAdmin: user.isAdmin,
  };
}

/** code をアクセストークンに換え、GitHub のユーザー情報を取る。トークンは保存しない */
async function fetchGitHubUser(
  env: AppEnv["Bindings"],
  code: string,
  verifier: string,
  redirectUri: string,
): Promise<GitHubUser | null> {
  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
  });
  if (!tokenRes.ok) return null;
  const token = (await tokenRes.json()) as { access_token?: string };
  if (!token.access_token) return null;

  const userRes = await fetch("https://api.github.com/user", {
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${token.access_token}`,
      Accept: "application/vnd.github+json",
      // GitHub の API は User-Agent がないと 403 を返す
      "User-Agent": "momopo",
    },
  });
  if (!userRes.ok) return null;
  const user = (await userRes.json()) as Partial<GitHubUser>;
  if (typeof user.id !== "number" || typeof user.login !== "string") return null;
  return {
    id: user.id,
    login: user.login,
    name: typeof user.name === "string" ? user.name : null,
    avatar_url: typeof user.avatar_url === "string" ? user.avatar_url : null,
  };
}

/**
 * ユーザーを保存する（2 回目以降は GitHub の最新の値で更新する）。保存した行を返す。
 * 表示名は sanitizeProfileName で整えてから保存する（制御文字・双方向制御文字を除き、見えない文字だけなら null）。
 * 無効にした日時（disabled_at）は更新しない。再ログインで無効が解けないようにするため。
 * 通知の既読の境界（notifications_read_seq）は、初めてのログイン（行を作るとき）だけ、その時点の最大の seq にする。
 * 入る前に出た全員向けの通知を既読の扱いにするため（#61）。2 回目以降のログイン（上書き）では触らない
 */
async function upsertUser(c: Context<AppEnv>, github: GitHubUser): Promise<UserRow> {
  const now = new Date().toISOString();
  const profile = {
    githubUsername: github.login,
    name: sanitizeProfileName(github.name),
    avatarUrl: github.avatar_url,
    updatedAt: now,
  };
  // 設定に書いてある人は運営にする。書いていない人の運営フラグは変えない
  const grantAdmin = adminIds(c.env.ADMIN_GITHUB_IDS).has(github.id);
  const [user] = await drizzle(c.env.DB)
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      githubId: github.id,
      isAdmin: grantAdmin,
      createdAt: now,
      notificationsReadSeq: sql`(select coalesce(max(${notifications.seq}), 0) from ${notifications})`,
      ...profile,
    })
    .onConflictDoUpdate({
      target: users.githubId,
      set: grantAdmin ? { ...profile, isAdmin: true } : profile,
    })
    .returning();
  if (!user) throw new Error("ユーザーを保存できませんでした");
  return user;
}

export const authRoutes = new Hono<AppEnv>()
  // ログイン開始。GitHub の同意画面へ送る
  .get("/login", async (c) => {
    if (!c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET) {
      return loginErrorRedirect(c, "not_configured");
    }
    const state = randomToken();
    const verifier = randomToken();
    setTxCookie(c, TX_COOKIE, `${state}.${verifier}`);
    // 戻り先は検証してから入れる。使えない値や指定がなければ、前のログインの途中で残った戻り先も消す
    // （やめたログインの戻り先に、あとの別のログインで移らないように）
    const next = safeNextPath(c.req.query("next"));
    if (next) setTxCookie(c, NEXT_COOKIE, next);
    else deleteTxCookie(c, NEXT_COOKIE);

    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", c.env.GITHUB_CLIENT_ID);
    url.searchParams.set("redirect_uri", callbackUrl(c.req.url));
    url.searchParams.set("scope", "read:user");
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", await pkceChallenge(verifier));
    url.searchParams.set("code_challenge_method", "S256");
    return c.redirect(url.toString());
  })
  // GitHub からの戻り先
  .get("/callback", async (c) => {
    const tx = getCookie(c, TX_COOKIE);
    const next = getCookie(c, NEXT_COOKIE);
    // どちらも一度きりの値なので、成否にかかわらず消す
    clearLoginTxCookies(c);

    const code = c.req.query("code");
    const state = c.req.query("state");
    const [expectedState, verifier] = (tx ?? "").split(".");
    if (c.req.query("error")) return loginErrorRedirect(c, "denied");
    if (!code || !state || !expectedState || !verifier || !safeEqual(state, expectedState)) {
      return loginErrorRedirect(c, "invalid_state");
    }

    // 通信の失敗や GitHub の想定外の応答も、500 にせずログイン画面のエラーとして返す
    let github: GitHubUser | null = null;
    try {
      github = await fetchGitHubUser(c.env, code, verifier, callbackUrl(c.req.url));
    } catch (e) {
      console.error("GitHub との通信に失敗しました:", e instanceof Error ? e.name : "unknown");
    }
    if (!github) return loginErrorRedirect(c, "github_failed");

    try {
      const user = await upsertUser(c, github);
      // 運営が無効にした人には、セッションを作らない
      if (user.disabledAt !== null) return loginErrorRedirect(c, "disabled");
      await startSession(c, user.id);
    } catch (e) {
      console.error("ログインの保存に失敗しました:", e instanceof Error ? e.message : "unknown");
      return loginErrorRedirect(c, "server_error");
    }
    // Cookie の値は利用者の手元で書き換えられるので、入れるときに確かめていても、使う前にもう一度確かめる
    return c.redirect(safeNextPath(next) ?? "/");
  })
  .post("/logout", async (c) => {
    await endSession(c);
    return c.json({ ok: true as const });
  })
  // すべての端末からログアウトする。本人のセッションを（この端末のものも含めて）すべて消す
  .post("/logout-all", requireUser, async (c) => {
    // requireUser を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const user = c.var.user;
    if (!user) return c.json({ ok: false as const, error: "unauthorized" }, 401);
    await endAllSessions(c, user.id);
    return c.json({ ok: true as const });
  })
  // 自分の情報。未ログイン（無効にされた人も含む）なら user は null
  .get("/me", (c) => {
    const body: MeResponse = { user: c.var.user ? toPublicUser(c.var.user) : null };
    return c.json(body);
  });
