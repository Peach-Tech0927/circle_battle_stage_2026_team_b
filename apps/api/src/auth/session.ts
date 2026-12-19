import { and, eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { sessions, users } from "../db/schema";
import type { AppEnv } from "../env";
import { randomToken, sha256Hex } from "./crypto";

const DAY_SECONDS = 60 * 60 * 24;
/** 使わなければ切れるまでの長さ（14 日）。使うたびに、ここまで延ばす */
export const SESSION_IDLE_SECONDS = DAY_SECONDS * 14;
/** 使い続けても、ログインからこれ以上は延ばさない（60 日） */
export const SESSION_ABSOLUTE_SECONDS = DAY_SECONDS * 60;
/** 延長の書き込みは、期限が少なくともこれだけ延びるときだけ行う（1 日 1 回まで） */
export const SESSION_EXTEND_STEP_SECONDS = DAY_SECONDS;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/** https のときだけ Secure を付ける（ローカルの http://localhost でも動かすため） */
export function isSecure(c: Context<AppEnv>): boolean {
  return new URL(c.req.url).protocol === "https:";
}

/**
 * セッションの Cookie の名前。https では __Host-session（Secure・Path=/・Domain なしを強制でき、
 * サブドメインなどからの上書きを防げる）。http の localhost では Secure を付けられないので session のまま。
 * 読むときも、その環境の名前だけを読む（https で session を送られても使わない）
 */
export function sessionCookieName(c: Context<AppEnv>): string {
  return isSecure(c) ? "__Host-session" : "session";
}

/** 発行と削除で同じ属性を使う。__Host- の決まり（Secure・Path=/・Domain なし）もこれで満たす */
function sessionCookieOptions(c: Context<AppEnv>) {
  return { httpOnly: true, secure: isSecure(c), sameSite: "Lax", path: "/" } as const;
}

/** セッションの Cookie を発行する。maxAge は DB に保存した期限までの残り秒 */
function setSessionCookie(c: Context<AppEnv>, token: string, maxAge: number): void {
  setCookie(c, sessionCookieName(c), token, { ...sessionCookieOptions(c), maxAge });
  c.set("sessionCookieDecided", true);
}

/** セッションの Cookie を消す */
function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, sessionCookieName(c), sessionCookieOptions(c));
  c.set("sessionCookieDecided", true);
}

function readSessionToken(c: Context<AppEnv>): string | undefined {
  return getCookie(c, sessionCookieName(c));
}

/** ログインの日時（ISO 文字列）を UNIX 秒にする。読めなければ null（そのセッションは失効扱い） */
function createdAtSeconds(createdAt: string): number | null {
  const ms = Date.parse(createdAt);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

/** 使われたときの新しい期限。使わなければ 14 日で切れ、使い続けてもログインから 60 日まで */
export function slidingExpiry(now: number, createdAt: number): number {
  return Math.min(now + SESSION_IDLE_SECONDS, createdAt + SESSION_ABSOLUTE_SECONDS);
}

/**
 * 新しいセッションを作り、Cookie にセットする。Cookie には生の値、DB にはそのハッシュを入れる。
 * ログイン前から持っていたセッションは引き継がずに消す（必ず新しい値を発行する）。
 * 消すのと作るのは 1 回の batch で行うので、途中で失敗しても「古いのだけ消えた」状態にはならない。
 */
export async function startSession(c: Context<AppEnv>, userId: string): Promise<void> {
  const token = randomToken();
  const oldToken = readSessionToken(c);
  const db = drizzle(c.env.DB);
  const now = nowSeconds();
  await db.batch([
    // ついでに、期限の切れたセッションを掃除する。
    // 期限は login + 60 日を超えないので、expires_at < now の掃除だけで足りる
    db.delete(sessions).where(lt(sessions.expiresAt, now)),
    db.delete(sessions).where(eq(sessions.id, oldToken ? await sha256Hex(oldToken) : "")),
    db.insert(sessions).values({
      id: await sha256Hex(token),
      userId,
      expiresAt: now + SESSION_IDLE_SECONDS,
      createdAt: new Date(now * 1000).toISOString(),
    }),
  ]);
  setSessionCookie(c, token, SESSION_IDLE_SECONDS);
}

/** セッションを DB から消し、Cookie も消す */
export async function endSession(c: Context<AppEnv>): Promise<void> {
  const token = readSessionToken(c);
  if (token) {
    await drizzle(c.env.DB)
      .delete(sessions)
      .where(eq(sessions.id, await sha256Hex(token)));
  }
  clearSessionCookie(c);
}

/** その人のセッションをすべて消し（この端末のものも含む）、Cookie も消す。全端末からのログアウト */
export async function endAllSessions(c: Context<AppEnv>, userId: string): Promise<void> {
  await drizzle(c.env.DB).delete(sessions).where(eq(sessions.userId, userId));
  clearSessionCookie(c);
}

/**
 * Cookie からログイン中のユーザーを調べて c.var.user に入れる。未ログインなら null。
 * 運営が無効にした人（disabled_at がある人）も null にする。無効化はここで弾くのが本体で、
 * 無効化のときにセッションを消すのは後始末（ログインと無効化が同時に走って、セッションが残っても使えない）。
 *
 * 期限は expires_at と「ログインから 60 日」の両方で判定する。使えたセッションは期限を延ばす。
 * 書き込みは、新しい期限が今の期限より 1 日以上長いときだけ（1 日 1 回まで）。
 * 旧 expires_at を WHERE に入れるので、同時に来たリクエストのうち延ばすのは 1 つだけ。
 * 延ばせたら Cookie の maxAge も付け直す。ただし、この応答でルートがセッションの Cookie を決めていたら
 * （ログアウトの削除・ログインの発行）、そちらを優先して付けない
 */
export const loadUser = createMiddleware<AppEnv>(async (c, next) => {
  c.set("user", null);
  const token = readSessionToken(c);
  /** 延ばせたときの、Cookie に付け直す値と期限 */
  let extended: { token: string; expiresAt: number } | null = null;
  if (token) {
    const id = await sha256Hex(token);
    const db = drizzle(c.env.DB);
    const [row] = await db
      .select({ user: users, expiresAt: sessions.expiresAt, createdAt: sessions.createdAt })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.id, id));
    const now = nowSeconds();
    const createdAt = row ? createdAtSeconds(row.createdAt) : null;
    if (
      row &&
      createdAt !== null &&
      row.expiresAt > now &&
      createdAt + SESSION_ABSOLUTE_SECONDS > now &&
      row.user.disabledAt === null
    ) {
      c.set("user", row.user);
      const newExpiresAt = slidingExpiry(now, createdAt);
      if (newExpiresAt - row.expiresAt >= SESSION_EXTEND_STEP_SECONDS) {
        // 延長は付け足しの処理なので、失敗してもリクエストは続ける（今の期限のまま使える）。Cookie は付け直さない
        try {
          const updated = await db
            .update(sessions)
            .set({ expiresAt: newExpiresAt })
            .where(and(eq(sessions.id, id), eq(sessions.expiresAt, row.expiresAt)))
            .returning({ id: sessions.id });
          // 0 行なら、ほかのリクエストが先に延ばしたか、ログアウトで消えた。Cookie は付け直さない
          if (updated.length > 0) extended = { token, expiresAt: newExpiresAt };
        } catch (e) {
          console.error("セッションの延長に失敗しました:", e instanceof Error ? e.name : "unknown");
        }
      }
    }
  }
  await next();
  if (extended && !c.var.sessionCookieDecided) {
    setSessionCookie(c, extended.token, extended.expiresAt - nowSeconds());
  }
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
