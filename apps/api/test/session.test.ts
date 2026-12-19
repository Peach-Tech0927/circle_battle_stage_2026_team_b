import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import { sessions, users } from "../src/db/schema";
import { app } from "../src/index";
import { login, loginAsMember, request } from "./helpers";

// セッションの期限（使わなければ 14 日、使ってもログインから 60 日）と延長、Cookie の名前と属性、全端末からのログアウト。
// 日時はどれも、いまからの相対で作る。

const DAY = 60 * 60 * 24;
const nowSec = () => Math.floor(Date.now() / 1000);
const HTTPS = "https://app.example";

/**
 * 決まった期限とログインの日時で、セッションの行を直接入れる。Cookie に入れる生の値を返す。
 * expiresIn・createdAgo は、いまからの秒数
 */
async function insertSession(
  userId: string,
  { expiresIn, createdAgo }: { expiresIn: number; createdAgo: number },
): Promise<{ token: string; expiresAt: number }> {
  const token = randomToken();
  const now = nowSec();
  const expiresAt = now + expiresIn;
  await drizzle(env.DB)
    .insert(sessions)
    .values({
      id: await sha256Hex(token),
      userId,
      expiresAt,
      createdAt: new Date((now - createdAgo) * 1000).toISOString(),
    });
  return { token, expiresAt };
}

async function storedExpiresAt(token: string): Promise<number | undefined> {
  const [row] = await drizzle(env.DB)
    .select({ expiresAt: sessions.expiresAt })
    .from(sessions)
    .where(eq(sessions.id, await sha256Hex(token)));
  return row?.expiresAt;
}

async function sessionCount(userId: string): Promise<number> {
  return (await drizzle(env.DB).select().from(sessions).where(eq(sessions.userId, userId))).length;
}

/** 応答の Set-Cookie のうち、指定した名前のものすべて */
function setCookiesOf(res: Response, name: string): string[] {
  return res.headers.getSetCookie().filter((c) => c.startsWith(`${name}=`));
}

function maxAgeOf(setCookie: string | undefined): number | null {
  const m = /Max-Age=(\d+)/i.exec(setCookie ?? "");
  return m ? Number(m[1]) : null;
}

/** /api/auth/me で、ログイン中の人の ID を見る */
async function me(cookie: string, origin = "") {
  const res = await app.request(`${origin}/api/auth/me`, { headers: { Cookie: cookie } }, env);
  const body = (await res.json()) as { user: { id: string } | null };
  return { res, userId: body.user?.id ?? null };
}

describe("期限の延長", () => {
  test("新しい期限が今の期限より 1 日以上長くならなければ、書き込まず Cookie も付けない", async () => {
    const { user } = await loginAsMember();
    // 新しい期限（いま + 14 日）との差は 1 日に 1 時間足りない
    const s = await insertSession(user.id, { expiresIn: 13 * DAY + 3600, createdAgo: 3600 });

    const { res, userId } = await me(`session=${s.token}`);
    expect(userId).toBe(user.id);
    expect(setCookiesOf(res, "session")).toEqual([]);
    expect(await storedExpiresAt(s.token)).toBe(s.expiresAt);
  });

  test("1 日以上延びるなら、いま + 14 日まで延ばし、Cookie の Max-Age も付け直す", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: DAY });

    const before = nowSec();
    const { res, userId } = await me(`session=${s.token}`);
    expect(userId).toBe(user.id);
    const stored = (await storedExpiresAt(s.token)) ?? 0;
    expect(stored).toBeGreaterThanOrEqual(before + 14 * DAY);
    expect(stored).toBeLessThanOrEqual(nowSec() + 14 * DAY);

    const cookies = setCookiesOf(res, "session");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(new RegExp(`^session=${s.token};`));
    // Max-Age は保存した期限までの残り秒
    const maxAge = maxAgeOf(cookies[0]) ?? 0;
    expect(Math.abs(maxAge - (stored - nowSec()))).toBeLessThanOrEqual(2);
    expect(cookies[0]).toMatch(/HttpOnly/);
    expect(cookies[0]).toMatch(/SameSite=Lax/);
    expect(cookies[0]).toMatch(/Path=\//);

    // 続けて使っても、もう 1 日以上は延びないので書き込まない
    const again = await me(`session=${s.token}`);
    expect(again.userId).toBe(user.id);
    expect(setCookiesOf(again.res, "session")).toEqual([]);
    expect(await storedExpiresAt(s.token)).toBe(stored);
  });

  test("ログインから 60 日を超えては延ばさない", async () => {
    const { user } = await loginAsMember();
    // ログインから 50 日。いま + 14 日は上限（ログイン + 60 日 = いま + 10 日）を超える
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: 50 * DAY });

    const { res } = await me(`session=${s.token}`);
    const stored = (await storedExpiresAt(s.token)) ?? 0;
    // 行を入れた時点の「いま」+ 10 日 = ログイン + 60 日（ちょうど上限）
    expect(stored).toBe(s.expiresAt - 3600 + 10 * DAY);
    const maxAge = maxAgeOf(setCookiesOf(res, "session")[0]) ?? 0;
    expect(Math.abs(maxAge - (stored - nowSec()))).toBeLessThanOrEqual(2);
  });

  test("上限の直前では、使うたびに書き込まない", async () => {
    const { user } = await loginAsMember();
    // ログインから 59 日半で、期限はもう上限（ログイン + 60 日）にある
    const createdAgo = 59 * DAY + DAY / 2;
    const s = await insertSession(user.id, { expiresIn: 60 * DAY - createdAgo, createdAgo });

    for (let i = 0; i < 3; i++) {
      const { res, userId } = await me(`session=${s.token}`);
      expect(userId).toBe(user.id);
      expect(setCookiesOf(res, "session")).toEqual([]);
    }
    expect(await storedExpiresAt(s.token)).toBe(s.expiresAt);
  });

  test("以前の 30 日のセッションも、ログインから 60 日を上限にする（期限は縮めない）", async () => {
    const { user } = await loginAsMember();
    // 30 日で作ったばかりのセッション。いま + 14 日は今の期限より短いので、そのまま
    const fresh = await insertSession(user.id, { expiresIn: 30 * DAY, createdAgo: 0 });
    expect((await me(`session=${fresh.token}`)).userId).toBe(user.id);
    expect(await storedExpiresAt(fresh.token)).toBe(fresh.expiresAt);

    // 期限が残っていても、ログインから 60 日を過ぎていれば使えない
    const old = await insertSession(user.id, { expiresIn: 5 * DAY, createdAgo: 60 * DAY + 60 });
    expect((await me(`session=${old.token}`)).userId).toBeNull();
  });
});

describe("延長の同時実行と失敗", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("延長できるセッションで 2 本同時に送っても、延長の Set-Cookie は合計 1 つ以下で、期限は いま + 14 日", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: DAY });

    const before = nowSec();
    const results = await Promise.all([me(`session=${s.token}`), me(`session=${s.token}`)]);
    for (const r of results) expect(r.userId).toBe(user.id);
    const cookies = results.flatMap((r) => setCookiesOf(r.res, "session"));
    expect(cookies.length).toBeLessThanOrEqual(1);

    const stored = (await storedExpiresAt(s.token)) ?? 0;
    expect(stored).toBeGreaterThanOrEqual(before + 14 * DAY);
    expect(stored).toBeLessThanOrEqual(nowSec() + 14 * DAY);
    if (cookies[0]) {
      expect(Math.abs((maxAgeOf(cookies[0]) ?? 0) - (stored - nowSec()))).toBeLessThanOrEqual(2);
    }
  });

  test("延長の書き込みが失敗しても、リクエストは 500 にせず続け、Cookie は付け直さない", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: DAY });
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    // UPDATE の文だけを失敗させる D1
    const failingDb = new Proxy(env.DB, {
      get(target, prop) {
        if (prop === "prepare") {
          return (sql: string) => {
            if (/^\s*update/i.test(sql)) throw new Error("UPDATE に失敗した（テスト）");
            return target.prepare(sql);
          };
        }
        const value = Reflect.get(target, prop) as unknown;
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    const res = await app.request(
      "/api/auth/me",
      { headers: { Cookie: `session=${s.token}` } },
      { ...env, DB: failingDb },
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { user: { id: string } | null }).user?.id).toBe(user.id);
    expect(setCookiesOf(res, "session")).toEqual([]);
    expect(await storedExpiresAt(s.token)).toBe(s.expiresAt);
    expect(errorLog).toHaveBeenCalled();
  });
});

describe("失効", () => {
  test("期限（使わなかった 14 日）を過ぎたら未ログインで、延ばさない", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: -1, createdAgo: 15 * DAY });
    const { res, userId } = await me(`session=${s.token}`);
    expect(userId).toBeNull();
    expect(setCookiesOf(res, "session")).toEqual([]);
    expect(await storedExpiresAt(s.token)).toBe(s.expiresAt);
  });

  test("ログインから 60 日を過ぎたら、期限が残っていても未ログイン", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: DAY, createdAgo: 60 * DAY + 1 });
    const { res, userId } = await me(`session=${s.token}`);
    expect(userId).toBeNull();
    expect(setCookiesOf(res, "session")).toEqual([]);
  });

  test("ログインから 60 日の直前なら、まだ使える", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: 30, createdAgo: 60 * DAY - 60 });
    expect((await me(`session=${s.token}`)).userId).toBe(user.id);
  });

  test("ログインの日時が読めない行は、未ログイン扱い", async () => {
    const { user } = await loginAsMember();
    const token = randomToken();
    await drizzle(env.DB)
      .insert(sessions)
      .values({
        id: await sha256Hex(token),
        userId: user.id,
        expiresAt: nowSec() + DAY,
        createdAt: "not-a-date",
      });
    expect((await me(`session=${token}`)).userId).toBeNull();
  });
});

describe("Cookie の名前と属性", () => {
  test("https では __Host-session だけを読み、延長の Cookie も Secure・Path=/・Domain なしで付ける", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: 0 });

    const { res, userId } = await me(`__Host-session=${s.token}`, HTTPS);
    expect(userId).toBe(user.id);
    const cookies = setCookiesOf(res, "__Host-session");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/; Secure/);
    expect(cookies[0]).toMatch(/Path=\//);
    expect(cookies[0]).toMatch(/HttpOnly/);
    expect(cookies[0]).toMatch(/SameSite=Lax/);
    expect(cookies[0]).not.toMatch(/Domain=/i);
    // 旧名の Cookie は出さない
    expect(setCookiesOf(res, "session")).toEqual([]);
  });

  test("https で旧名の session だけを送っても、未ログイン扱い", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: DAY, createdAgo: 0 });
    const { res, userId } = await me(`session=${s.token}`, HTTPS);
    expect(userId).toBeNull();
    expect(res.headers.getSetCookie()).toEqual([]);

    const tasks = await app.request(
      `${HTTPS}/api/tasks`,
      { headers: { Cookie: `session=${s.token}` } },
      env,
    );
    expect(tasks.status).toBe(401);
  });

  test("http では session だけを読み、__Host-session は使わない", async () => {
    const { user } = await loginAsMember();
    const s = await insertSession(user.id, { expiresIn: DAY, createdAgo: 0 });
    expect((await me(`__Host-session=${s.token}`)).userId).toBeNull();
    expect((await me(`session=${s.token}`)).userId).toBe(user.id);
  });

  test("https のログアウトは、__Host-session を同じ属性で消す（延長の Cookie は載せない）", async () => {
    const { user } = await loginAsMember();
    // 延長が起きる状態にしておく
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: 0 });
    const res = await app.request(
      `${HTTPS}/api/auth/logout`,
      { method: "POST", headers: { Cookie: `__Host-session=${s.token}` } },
      env,
    );
    expect(res.status).toBe(200);
    const cookies = setCookiesOf(res, "__Host-session");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^__Host-session=;/);
    expect(cookies[0]).toMatch(/Max-Age=0/);
    expect(cookies[0]).toMatch(/; Secure/);
    expect(cookies[0]).toMatch(/Path=\//);
    expect(cookies[0]).not.toMatch(/Domain=/i);
    expect(await storedExpiresAt(s.token)).toBeUndefined();
  });

  test("http のログアウトは session を消す。延長が起きる状態でも、Set-Cookie は削除の 1 つだけ", async () => {
    const { user, cookie } = await loginAsMember();
    // login() の期限は 1 時間先なので、このリクエストで延長が起きる
    const res = await request("/api/auth/logout", { method: "POST", headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const cookies = setCookiesOf(res, "session");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^session=;/);
    expect(cookies[0]).toMatch(/Max-Age=0/);
    expect(cookies[0]).not.toMatch(/Secure/);
    expect(await sessionCount(user.id)).toBe(0);
  });
});

describe("POST /api/auth/logout-all", () => {
  test("本人のセッションをこの端末のものも含めてすべて消し、Cookie を消す。ほかの人のセッションは残す", async () => {
    const { user, cookie } = await loginAsMember();
    const other = await insertSession(user.id, { expiresIn: 5 * DAY, createdAgo: DAY });
    const someoneElse = await loginAsMember();
    expect(await sessionCount(user.id)).toBe(2);

    const res = await request("/api/auth/logout-all", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "http://localhost" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await sessionCount(user.id)).toBe(0);
    expect(await sessionCount(someoneElse.user.id)).toBe(1);

    // 延長が起きる状態（login() の期限は 1 時間先）でも、Set-Cookie は削除の 1 つだけ
    const cookies = setCookiesOf(res, "session");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^session=;/);
    expect(cookies[0]).toMatch(/Max-Age=0/);

    // ほかの端末のセッションも、もう使えない
    expect((await me(`session=${other.token}`)).userId).toBeNull();
    expect((await me(someoneElse.cookie)).userId).toBe(someoneElse.user.id);
  });

  test("https では __Host-session を消す", async () => {
    const { user } = await login();
    const s = await insertSession(user.id, { expiresIn: 3600, createdAgo: 0 });
    const res = await app.request(
      `${HTTPS}/api/auth/logout-all`,
      { method: "POST", headers: { Cookie: `__Host-session=${s.token}` } },
      env,
    );
    expect(res.status).toBe(200);
    const cookies = setCookiesOf(res, "__Host-session");
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^__Host-session=;.*Max-Age=0/);
    expect(cookies[0]).toMatch(/; Secure/);
    expect(await sessionCount(user.id)).toBe(0);
  });

  test("未ログインなら 401 で、何も消さない", async () => {
    const someone = await loginAsMember();
    const res = await request("/api/auth/logout-all", { method: "POST" });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
    expect(await sessionCount(someone.user.id)).toBe(1);
  });

  test("無効にされた人は 401", async () => {
    const { user, cookie } = await loginAsMember();
    await drizzle(env.DB)
      .update(users)
      .set({ disabledAt: new Date().toISOString() })
      .where(eq(users.id, user.id));
    const res = await request("/api/auth/logout-all", {
      method: "POST",
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });

  test("ほかのサイトからの POST は 403 で、セッションは残る", async () => {
    const { user, cookie } = await loginAsMember();
    const res = await request("/api/auth/logout-all", {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "bad_origin" });
    expect(await sessionCount(user.id)).toBe(1);
  });
});
