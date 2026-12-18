import type { MeResponse } from "@app/shared";
import { drizzle } from "drizzle-orm/d1";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { users, type UserRow } from "../db/schema";
import type { AppEnv } from "../env";
import { pkceChallenge, randomToken, safeEqual } from "./crypto";
import { endSession, isSecure, startSession } from "./session";

/** GitHub との通信を待つ上限 */
const GITHUB_TIMEOUT_MS = 10_000;

/** ログインの途中だけ使う Cookie。state と PKCE の verifier を入れる */
const TX_COOKIE = "oauth_tx";
const TX_PATH = "/api/auth";
const TX_SECONDS = 60 * 10;

/** GitHub の API が返すユーザー情報（項目名は GitHub のもの。login がユーザー名） */
type GitHubUser = { id: number; login: string; name: string | null; avatar_url: string | null };

function callbackUrl(requestUrl: string): string {
  return `${new URL(requestUrl).origin}/api/auth/callback`;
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
      "User-Agent": "peachtech-app",
    },
  });
  if (!userRes.ok) return null;
  const user = (await userRes.json()) as Partial<GitHubUser>;
  if (typeof user.id !== "number" || typeof user.login !== "string") return null;
  return {
    id: user.id,
    login: user.login,
    name: user.name ?? null,
    avatar_url: user.avatar_url ?? null,
  };
}

export const authRoutes = new Hono<AppEnv>()
  // ログイン開始。GitHub の同意画面へ送る
  .get("/login", async (c) => {
    if (!c.env.GITHUB_CLIENT_ID || !c.env.GITHUB_CLIENT_SECRET) {
      return c.redirect("/login?login_error=not_configured");
    }
    const state = randomToken();
    const verifier = randomToken();
    setCookie(c, TX_COOKIE, `${state}.${verifier}`, {
      httpOnly: true,
      secure: isSecure(c),
      sameSite: "Lax",
      path: TX_PATH,
      maxAge: TX_SECONDS,
    });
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
    // 一度きりの値なので、成否にかかわらず消す
    deleteCookie(c, TX_COOKIE, { path: TX_PATH, secure: isSecure(c) });

    const code = c.req.query("code");
    const state = c.req.query("state");
    const [expectedState, verifier] = (tx ?? "").split(".");
    if (c.req.query("error")) return c.redirect("/login?login_error=denied");
    if (!code || !state || !expectedState || !verifier || !safeEqual(state, expectedState)) {
      return c.redirect("/login?login_error=invalid_state");
    }

    // 通信の失敗や GitHub の想定外の応答も、500 にせずログイン画面のエラーとして返す
    let github: GitHubUser | null = null;
    try {
      github = await fetchGitHubUser(c.env, code, verifier, callbackUrl(c.req.url));
    } catch (e) {
      console.error("GitHub との通信に失敗しました:", e instanceof Error ? e.name : "unknown");
    }
    if (!github) return c.redirect("/login?login_error=github_failed");

    try {
      await saveUserAndStartSession(c, github);
    } catch (e) {
      console.error("ログインの保存に失敗しました:", e instanceof Error ? e.message : "unknown");
      return c.redirect("/login?login_error=server_error");
    }
    return c.redirect("/");
  })
  .post("/logout", async (c) => {
    await endSession(c);
    return c.json({ ok: true as const });
  })
  // 自分の情報。未ログインなら user は null
  .get("/me", (c) => {
    const body: MeResponse = { user: c.var.user ? toPublicUser(c.var.user) : null };
    return c.json(body);
  });

/** ユーザーを保存（2 回目以降は更新）し、新しいセッションを発行する */
async function saveUserAndStartSession(c: Context<AppEnv>, github: GitHubUser): Promise<void> {
  {
    const now = new Date().toISOString();
    const profile = {
      githubUsername: github.login,
      name: github.name,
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
        ...profile,
      })
      .onConflictDoUpdate({
        target: users.githubId,
        set: grantAdmin ? { ...profile, isAdmin: true } : profile,
      })
      .returning();
    if (!user) throw new Error("ユーザーを保存できませんでした");
    await startSession(c, user.id);
  }
}
