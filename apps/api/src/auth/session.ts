import { eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { sessions, users } from "../db/schema";
import type { AppEnv } from "../env";
import { randomToken, sha256Hex } from "./crypto";

const SESSION_COOKIE = "session";
/** セッションの長さ（30 日） */
const SESSION_SECONDS = 60 * 60 * 24 * 30;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** https のときだけ Secure を付ける（ローカルの http://localhost でも動かすため） */
export function isSecure(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:";
}

/**
 * 新しいセッションを作り、Cookie にセットする。Cookie には生の値、DB にはそのハッシュを入れる。
 * ログイン前から持っていたセッションは引き継がずに消す（必ず新しい値を発行する）。
 * 消すのと作るのは 1 回の batch で行うので、途中で失敗しても「古いのだけ消えた」状態にはならない。
 */
export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken();
  const oldToken = getCookie(c, SESSION_COOKIE);
  const db = drizzle(c.env.DB);
  const now = nowSeconds();
  await db.batch([
    // ついでに、期限の切れたセッションを掃除する
    db.delete(sessions).where(lt(sessions.expiresAt, now)),
    db.delete(sessions).where(eq(sessions.id, oldToken ? await sha256Hex(oldToken) : "")),
    db.insert(sessions).values({
      id: await sha256Hex(token),
      userId,
      expiresAt: now + SESSION_SECONDS,
      createdAt: new Date().toISOString(),
    }),
  ]);
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_SECONDS,
  });
}

/** セッションを DB から消し、Cookie も消す */
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    await drizzle(c.env.DB)
      .delete(sessions)
      .where(eq(sessions.id, await sha256Hex(token)));
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: isSecure(c) });
}

/**
 * Cookie からログイン中のユーザーを調べて c.var.user に入れる。未ログインなら null。
 * 運営が無効にした人（disabled_at がある人）も null にする。無効化はここで弾くのが本体で、
 * 無効化のときにセッションを消すのは後始末（ログインと無効化が同時に走って、セッションが残っても使えない）
 */
export const loadUser = createMiddleware<AppEnv>(async (c, next) => {
  c.set("user", null);
  const token = getCookie(c, SESSION_COOKIE);
  if (token) {
    const [row] = await drizzle(c.env.DB)
      .select({ user: users, expiresAt: sessions.expiresAt })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, await sha256Hex(token)));
    if (row && row.expiresAt > nowSeconds() && row.user.disabledAt === null) {
      c.set("user", row.user);
    }
  }
  await next();
});

/** ログインしていなければ 401 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.var.user) return c.json({ ok: false, error: "unauthorized" }, 401);
  await next();
});

/** 運営でなければ 403（未ログインは 401）。運営かどうかは毎回 DB の値で判定する */
export const requireAdmin = createMiddleware<AppEnv>(async (c, next) => {
  if (!c.var.user) return c.json({ ok: false, error: "unauthorized" }, 401);
  if (!c.var.user.isAdmin) return c.json({ ok: false, error: "forbidden" }, 403);
  await next();
});

/**
 * 他のサイトから勝手に POST などを送られないようにする（CSRF 対策）。
 * ブラウザは書き込み系のリクエストに Origin を付けるので、それが自分のサイトでなければ断る。
 */
export const sameOriginOnly = createMiddleware<AppEnv>(async (c, next) => {
  const safe = c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS";
  const origin = c.req.header("Origin");
  if (!safe && origin && origin !== new URL(c.req.url).origin) {
    return c.json({ ok: false, error: "bad_origin" }, 403);
  }
  await next();
});
