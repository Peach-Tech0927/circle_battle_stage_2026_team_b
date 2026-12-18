import { env } from "cloudflare:workers";
import {
  adminMemberActionResponseSchema,
  adminMembersResponseSchema,
  rankingResponseSchema,
} from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import { pointEntries, progress, sessions, tasks, users } from "../src/db/schema";
import {
  insertGrant,
  insertProgress,
  login,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
} from "./helpers";

// 運営のメンバーの管理（/api/admin/members）。無効化・解除と、無効な人が API を使えないこと

/** 本文なしの POST。hc の $post({ param }) と同じく、Content-Type も付けない */
function post(path: string, cookie?: string, headers: Record<string, string> = {}) {
  return request(path, {
    method: "POST",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
  });
}

const disable = (userId: string, cookie?: string) =>
  post(`/api/admin/members/${userId}/disable`, cookie);
const enable = (userId: string, cookie?: string) =>
  post(`/api/admin/members/${userId}/enable`, cookie);

/** その人のセッションをもう 1 つ作る（別の端末でもログインしている状態）。Cookie の値を返す */
async function addSession(userId: string): Promise<string> {
  const token = randomToken();
  await drizzle(env.DB)
    .insert(sessions)
    .values({
      id: await sha256Hex(token),
      userId,
      expiresAt: Math.floor(Date.now() / 1000) + 60 * 60,
      createdAt: new Date().toISOString(),
    });
  return `session=${token}`;
}

async function sessionCount(userId: string): Promise<number> {
  const rows = await drizzle(env.DB).select().from(sessions).where(eq(sessions.userId, userId));
  return rows.length;
}

async function progressOf(id: string) {
  const [row] = await drizzle(env.DB).select().from(progress).where(eq(progress.id, id));
  return row;
}

/** 定員つきのタスクを DB に直接入れる。締め切りはいまから 1 日後 */
async function insertTaskWithCapacity(capacity: number) {
  const now = new Date().toISOString();
  const [row] = await drizzle(env.DB)
    .insert(tasks)
    .values({
      id: crypto.randomUUID(),
      title: "定員つき",
      description: "説明",
      rewardPoints: 10,
      createdAt: now,
      updatedAt: now,
      type: "contribution",
      capacity,
      closesAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    })
    .returning();
  if (!row) throw new Error("テスト用のタスクを作れませんでした");
  return row;
}

describe("権限", () => {
  const routes: [string, (id: string, cookie?: string) => Response | Promise<Response>][] = [
    ["GET 一覧", (_id, cookie) => send("GET", "/api/admin/members", cookie)],
    ["POST 無効化", disable],
    ["POST 解除", enable],
  ];

  test.each(routes)("%s: 未ログインは 401", async (_label, call) => {
    const target = await loginAsMember();
    const res = await call(target.user.id);
    expect(res.status).toBe(401);
  });

  test.each(routes)("%s: メンバーは 403", async (_label, call) => {
    const member = await loginAsMember();
    const target = await loginAsMember();
    const res = await call(target.user.id, member.cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "forbidden" });
  });

  test("ほかのサイトからの無効化は断る", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const res = await post(`/api/admin/members/${target.user.id}/disable`, admin.cookie, {
      Origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
    expect(
      (await drizzle(env.DB).select().from(users).where(eq(users.id, target.user.id)))[0]
        ?.disabledAt,
    ).toBeNull();
  });
});

describe("GET /api/admin/members", () => {
  test("運営かどうかと無効にした日時を含めて、全員を返す", async () => {
    const admin = await loginAsAdmin();
    const member = await login({ name: "桃 太郎", avatarUrl: "https://example.com/a.png" });
    await disable(member.user.id, admin.cookie);

    const res = await send("GET", "/api/admin/members", admin.cookie);
    expect(res.status).toBe(200);
    const { items } = adminMembersResponseSchema.parse(await res.json());
    const mine = items.find((m) => m.id === admin.user.id);
    const theirs = items.find((m) => m.id === member.user.id);
    expect(mine).toEqual({
      id: admin.user.id,
      githubUsername: admin.user.githubUsername,
      name: null,
      avatarUrl: null,
      isAdmin: true,
      disabledAt: null,
    });
    expect(theirs).toMatchObject({ name: "桃 太郎", isAdmin: false });
    expect(theirs?.disabledAt).toEqual(expect.any(String));
  });

  test("無効化の日時は、メンバー向けの /api/auth/me や /api/me/summary には出ない", async () => {
    const member = await loginAsMember();
    const me = (await (await send("GET", "/api/auth/me", member.cookie)).json()) as {
      user: Record<string, unknown>;
    };
    expect(Object.keys(me.user)).not.toContain("disabledAt");
    const summary = (await (await send("GET", "/api/me/summary", member.cookie)).json()) as {
      user: Record<string, unknown>;
    };
    expect(Object.keys(summary.user)).not.toContain("disabledAt");
  });
});

describe("POST /api/admin/members/:userId/disable", () => {
  test("無効にすると、その人のセッションがすべて消え、Cookie では API を使えなくなる", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const otherDevice = await addSession(target.user.id);
    expect(await sessionCount(target.user.id)).toBe(2);

    const res = await disable(target.user.id, admin.cookie);
    expect(res.status).toBe(200);
    const body = adminMemberActionResponseSchema.parse(await res.json());
    expect(body.member.id).toBe(target.user.id);
    expect(body.member.disabledAt).toEqual(expect.any(String));

    expect(await sessionCount(target.user.id)).toBe(0);
    for (const cookie of [target.cookie, otherDevice]) {
      expect((await send("GET", "/api/tasks", cookie)).status).toBe(401);
      expect(await (await send("GET", "/api/auth/me", cookie)).json()).toEqual({ user: null });
    }
    // 運営本人のセッションは残る
    expect((await send("GET", "/api/tasks", admin.cookie)).status).toBe(200);
  });

  test("参加中・承認待ちの参加を外し（理由は admin）、完了・外れた参加と台帳はそのまま残す", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const [t1, t2, t3, t4] = [
      await insertTaskWithCapacity(5),
      await insertTaskWithCapacity(5),
      await insertTaskWithCapacity(5),
      await insertTaskWithCapacity(5),
    ];
    const inProgress = await insertProgress(t1!.id, target.user.id, "in_progress");
    const submitted = await insertProgress(t2!.id, target.user.id, "submitted");
    const completed = await insertProgress(t3!.id, target.user.id, "completed");
    const grant = await insertGrant(completed, 30);
    const released = await insertProgress(t4!.id, target.user.id, "released");

    expect((await disable(target.user.id, admin.cookie)).status).toBe(200);

    for (const row of [inProgress, submitted]) {
      const after = await progressOf(row.id);
      expect(after).toMatchObject({ status: "released", releasedReason: "admin" });
      expect(after?.updatedAt).not.toBe(row.updatedAt);
    }
    expect(await progressOf(completed.id)).toEqual(completed);
    expect(await progressOf(released.id)).toEqual(released);
    const entries = await drizzle(env.DB)
      .select()
      .from(pointEntries)
      .where(eq(pointEntries.userId, target.user.id));
    expect(entries).toEqual([grant]);
  });

  test("外した参加の分、定員が空き、ほかの人が参加できる", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const other = await loginAsMember();
    const task = await insertTaskWithCapacity(1);
    await insertProgress(task.id, target.user.id, "in_progress");

    const full = await post(`/api/tasks/${task.id}/participation`, other.cookie);
    expect(full.status).toBe(409);

    expect((await disable(target.user.id, admin.cookie)).status).toBe(200);
    const joined = await post(`/api/tasks/${task.id}/participation`, other.cookie);
    expect(joined.status).toBe(201);
  });

  test("獲得したポイントは、ランキングにそのまま残る", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const task = await insertTaskWithCapacity(5);
    await insertGrant(await insertProgress(task.id, target.user.id, "completed"), 40);

    expect((await disable(target.user.id, admin.cookie)).status).toBe(200);
    const res = await send("GET", "/api/ranking?period=total", admin.cookie);
    const ranking = rankingResponseSchema.parse(await res.json());
    expect(ranking.entries.find((entry) => entry.user.id === target.user.id)?.points).toBe(40);
  });

  test("自分自身は無効にできない（400）。自分のセッションと参加は消えない", async () => {
    const admin = await loginAsAdmin();
    const task = await insertTaskWithCapacity(5);
    const mine = await insertProgress(task.id, admin.user.id, "in_progress");

    const res = await disable(admin.user.id, admin.cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "cannot_disable_self" });

    expect((await send("GET", "/api/tasks", admin.cookie)).status).toBe(200);
    expect(await sessionCount(admin.user.id)).toBe(1);
    expect(await progressOf(mine.id)).toEqual(mine);
  });

  test("ほかの運営は無効にできる", async () => {
    const admin = await loginAsAdmin();
    const otherAdmin = await loginAsAdmin();
    expect((await disable(otherAdmin.user.id, admin.cookie)).status).toBe(200);
    // 無効にされた運営は、運営の API も使えない
    expect((await send("GET", "/api/admin/members", otherAdmin.cookie)).status).toBe(401);
  });

  test("すでに無効なら 409", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    expect((await disable(target.user.id, admin.cookie)).status).toBe(200);
    const res = await disable(target.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "already_disabled" });
  });

  test("存在しない ID は 404", async () => {
    const admin = await loginAsAdmin();
    const res = await disable(crypto.randomUUID(), admin.cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });
});

describe("POST /api/admin/members/:userId/enable", () => {
  test("解除すると、無効にした日時が消える。外した参加は戻さない", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const task = await insertTaskWithCapacity(5);
    const row = await insertProgress(task.id, target.user.id, "in_progress");
    await disable(target.user.id, admin.cookie);

    const res = await enable(target.user.id, admin.cookie);
    expect(res.status).toBe(200);
    const body = adminMemberActionResponseSchema.parse(await res.json());
    expect(body.member).toMatchObject({ id: target.user.id, disabledAt: null });
    expect(await progressOf(row.id)).toMatchObject({ status: "released", releasedReason: "admin" });

    // 消したセッションは戻らないが、新しいセッションなら使える
    expect((await send("GET", "/api/tasks", target.cookie)).status).toBe(401);
    const cookie = await addSession(target.user.id);
    expect((await send("GET", "/api/tasks", cookie)).status).toBe(200);
  });

  test("無効になっていなければ 409", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const res = await enable(target.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "not_disabled" });
  });

  test("存在しない ID は 404", async () => {
    const admin = await loginAsAdmin();
    const res = await enable(crypto.randomUUID(), admin.cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });
});

describe("loadUser の無効の判定", () => {
  // 無効化で消したセッションに頼らず、loadUser だけで弾けることを確かめる。
  // 無効にしたあとにセッションを DB に作り直す（ログインと無効化が同時に走って、セッションが残った状況）
  test("無効な人のセッションが残っていても、API はログインしていない扱いにする", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    expect((await disable(target.user.id, admin.cookie)).status).toBe(200);

    const cookie = await addSession(target.user.id);
    expect((await send("GET", "/api/tasks", cookie)).status).toBe(401);
    expect(await (await send("GET", "/api/auth/me", cookie)).json()).toEqual({ user: null });
  });

  test("無効な運営のセッションが残っていても、運営の API は 401", async () => {
    const admin = await loginAsAdmin();
    const otherAdmin = await loginAsAdmin();
    expect((await disable(otherAdmin.user.id, admin.cookie)).status).toBe(200);

    const cookie = await addSession(otherAdmin.user.id);
    expect((await send("GET", "/api/admin/members", cookie)).status).toBe(401);
  });
});

describe("すでに無効な人をもう一度無効にしたとき", () => {
  test("409 を返す。後始末（セッションの削除・参加を外す）はもう一度流れる", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    expect((await disable(target.user.id, admin.cookie)).status).toBe(200);
    // 無効にしたあとに残ったセッションと参加（ログインや参加と無効化が同時に走った場合）
    await addSession(target.user.id);
    const task = await insertTaskWithCapacity(5);
    const row = await insertProgress(task.id, target.user.id, "in_progress");

    const res = await disable(target.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "already_disabled" });
    expect(await sessionCount(target.user.id)).toBe(0);
    expect(await progressOf(row.id)).toMatchObject({ status: "released", releasedReason: "admin" });
  });
});
