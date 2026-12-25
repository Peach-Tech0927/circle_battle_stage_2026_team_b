import { env } from "cloudflare:workers";
import {
  adminMemberActionResponseSchema,
  adminMembersResponseSchema,
  rankingResponseSchema,
} from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { afterEach, describe, expect, test, vi } from "vitest";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import {
  type UserRow,
  notifications,
  pointEntries,
  progress,
  sessions,
  tasks,
  users,
} from "../src/db/schema";
import type { AppEnv, Bindings } from "../src/env";
import { app } from "../src/index";
import { adminMemberRoutes } from "../src/users/admin-member-routes";
import {
  insertGrant,
  insertProgress,
  login,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
} from "./helpers";

// 運営のメンバーの管理（/api/admin/members）。無効化・解除、運営にする・運営から外す操作と、無効な人が API を使えないこと

afterEach(() => vi.restoreAllMocks());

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

const grantAdmin = (userId: string, cookie?: string) =>
  post(`/api/admin/members/${userId}/grant-admin`, cookie);
const revokeAdmin = (userId: string, cookie?: string) =>
  post(`/api/admin/members/${userId}/revoke-admin`, cookie);

/** バインディングや設定を差し替えて、本文なしのリクエストを送る */
function requestWith(
  overrides: Partial<Bindings>,
  method: "GET" | "POST",
  path: string,
  cookie: string,
) {
  return app.request(path, { method, headers: { Cookie: cookie } }, { ...env, ...overrides });
}

async function userOf(id: string): Promise<UserRow> {
  const [row] = await drizzle(env.DB).select().from(users).where(eq(users.id, id));
  if (!row) throw new Error("ユーザーがいません");
  return row;
}

/** その人あての通知を、作られた順に返す */
const notificationsTo = (userId: string) =>
  drizzle(env.DB)
    .select()
    .from(notifications)
    .where(eq(notifications.recipientId, userId))
    .orderBy(notifications.seq);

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
    ["POST 運営にする", grantAdmin],
    ["POST 運営から外す", revokeAdmin],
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
      isConfiguredAdmin: false,
      disabledAt: null,
    });
    expect(theirs).toMatchObject({ name: "桃 太郎", isAdmin: false });
    expect(theirs?.disabledAt).toEqual(expect.any(String));
  });

  test("ADMIN_GITHUB_IDS の人だけ isConfiguredAdmin が true になる。GitHub の数値 ID は返さない", async () => {
    const admin = await loginAsAdmin();
    const configured = await loginAsAdmin();
    // 設定に足したあと、まだログインし直していない人
    const notYet = await loginAsMember();
    const res = await requestWith(
      { ADMIN_GITHUB_IDS: `${configured.user.githubId},${notYet.user.githubId}` },
      "GET",
      "/api/admin/members",
      admin.cookie,
    );
    const text = await res.text();
    expect(text).not.toMatch(/githubId|github_id/);
    const { items } = adminMembersResponseSchema.parse(JSON.parse(text));
    const flags = (id: string) => {
      const item = items.find((m) => m.id === id);
      return [item?.isAdmin, item?.isConfiguredAdmin];
    };
    expect(flags(admin.user.id)).toEqual([true, false]);
    expect(flags(configured.user.id)).toEqual([true, true]);
    expect(flags(notYet.user.id)).toEqual([false, true]);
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

  test("設定の運営（ADMIN_GITHUB_IDS）は無効にできない（400）。セッションも参加も消えない", async () => {
    const admin = await loginAsAdmin();
    const configured = await loginAsAdmin();
    const task = await insertTaskWithCapacity(5);
    const row = await insertProgress(task.id, configured.user.id, "in_progress");

    const res = await requestWith(
      { ADMIN_GITHUB_IDS: String(configured.user.githubId) },
      "POST",
      `/api/admin/members/${configured.user.id}/disable`,
      admin.cookie,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "cannot_disable_configured_admin" });
    expect(await userOf(configured.user.id)).toEqual(configured.user);
    expect(await sessionCount(configured.user.id)).toBe(1);
    expect(await progressOf(row.id)).toEqual(row);
  });

  test("設定の運営が自分を無効にしようとしたら、自分自身の理由を返す", async () => {
    const admin = await loginAsAdmin();
    const res = await requestWith(
      { ADMIN_GITHUB_IDS: String(admin.user.githubId) },
      "POST",
      `/api/admin/members/${admin.user.id}/disable`,
      admin.cookie,
    );
    expect(await res.json()).toEqual({ ok: false, error: "cannot_disable_self" });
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

describe("無効な設定の運営", () => {
  test("有効に戻せる（設定に足す前に無効にされた人が、締め出されたままにならない）", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsAdmin();
    await disable(target.user.id, admin.cookie);
    const res = await requestWith(
      { ADMIN_GITHUB_IDS: String(target.user.githubId) },
      "POST",
      `/api/admin/members/${target.user.id}/enable`,
      admin.cookie,
    );
    expect(res.status).toBe(200);
    const { member } = adminMemberActionResponseSchema.parse(await res.json());
    expect(member).toMatchObject({ disabledAt: null, isConfiguredAdmin: true });
  });
});

describe("POST /api/admin/members/:userId/grant-admin", () => {
  test("運営になり、本人あての通知が 1 件入る。次のリクエストから運営の API を使える", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    expect((await send("GET", "/api/admin/members", target.cookie)).status).toBe(403);

    const res = await grantAdmin(target.user.id, admin.cookie);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("githubId");
    const { member } = adminMemberActionResponseSchema.parse(JSON.parse(text));
    expect(member).toEqual({
      id: target.user.id,
      githubUsername: target.user.githubUsername,
      name: null,
      avatarUrl: null,
      isAdmin: true,
      isConfiguredAdmin: false,
      disabledAt: null,
    });

    const after = await userOf(target.user.id);
    expect(after).toEqual({ ...target.user, isAdmin: true, updatedAt: after.updatedAt });
    const rows = await notificationsTo(target.user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "admin_granted",
      title: "運営になりました",
      taskId: null,
      body: null,
      points: null,
      createdBy: admin.user.id,
      createdAt: after.updatedAt,
      updatedAt: after.updatedAt,
    });
    expect((await send("GET", "/api/admin/members", target.cookie)).status).toBe(200);
  });

  test("通知は本人の一覧と未読の件数にだけ出て、誰が運営にしたかは返さない", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const other = await loginAsMember();
    const unread = async (cookie: string) =>
      (
        (await (await send("GET", "/api/notifications/unread-count", cookie)).json()) as {
          count: number;
        }
      ).count;
    const before = [await unread(target.cookie), await unread(other.cookie)];
    await grantAdmin(target.user.id, admin.cookie);
    expect([await unread(target.cookie), await unread(other.cookie)]).toEqual([
      before[0]! + 1,
      before[1],
    ]);

    const list = async (cookie: string) =>
      (
        (await (await send("GET", "/api/notifications", cookie)).json()) as {
          items: Record<string, unknown>[];
        }
      ).items;
    const mine = (await list(target.cookie)).filter((item) => item.kind === "admin_granted");
    expect(mine).toEqual([
      {
        id: expect.any(String),
        kind: "admin_granted",
        title: "運営になりました",
        points: null,
        taskId: null,
        createdAt: expect.any(String),
        read: false,
      },
    ]);
    expect((await list(other.cookie)).some((item) => item.kind === "admin_granted")).toBe(false);
    // 詳細の画面は手で書いたお知らせだけのもの
    expect((await send("GET", `/api/notifications/${mine[0]!.id}`, target.cookie)).status).toBe(
      404,
    );
  });

  test("外してからもう一度運営にすると、通知がもう 1 件入る。外したときは通知を作らず、前の通知も消さない", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    await grantAdmin(target.user.id, admin.cookie);
    expect((await revokeAdmin(target.user.id, admin.cookie)).status).toBe(200);
    expect(await notificationsTo(target.user.id)).toHaveLength(1);
    expect((await grantAdmin(target.user.id, admin.cookie)).status).toBe(200);
    expect(await notificationsTo(target.user.id)).toHaveLength(2);
  });

  test("設定の運営でまだ運営でない人も、運営にできる", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const res = await requestWith(
      { ADMIN_GITHUB_IDS: String(target.user.githubId) },
      "POST",
      `/api/admin/members/${target.user.id}/grant-admin`,
      admin.cookie,
    );
    expect(res.status).toBe(200);
    const { member } = adminMemberActionResponseSchema.parse(await res.json());
    expect(member).toMatchObject({ isAdmin: true, isConfiguredAdmin: true });
  });

  test("すでに運営なら 409 で、通知は増えない（自分自身も同じ）", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    await grantAdmin(target.user.id, admin.cookie);
    for (const [id, count] of [
      [target.user.id, 1],
      [admin.user.id, 0],
    ] as const) {
      const res = await grantAdmin(id, admin.cookie);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, error: "already_admin" });
      expect(await notificationsTo(id)).toHaveLength(count);
    }
  });

  test("同じ人を同時に運営にしても、成功は 1 本だけで、通知も 1 件だけ入る", async () => {
    const admin = await loginAsAdmin();
    const other = await loginAsAdmin();
    const target = await loginAsMember();
    const responses = await Promise.all([
      grantAdmin(target.user.id, admin.cookie),
      grantAdmin(target.user.id, other.cookie),
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    const refused = responses.find((res) => res.status === 409);
    expect(await refused?.json()).toEqual({ ok: false, error: "already_admin" });
    expect(await notificationsTo(target.user.id)).toHaveLength(1);
  });

  test("無効な運営は、無効なことより先に、すでに運営だと返す", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsAdmin();
    await disable(target.user.id, admin.cookie);
    const res = await grantAdmin(target.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "already_admin" });
    expect(await notificationsTo(target.user.id)).toEqual([]);
  });

  test("通知を入れたあとの更新が失敗したら 500 で、通知も残らない", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    // 運営にする UPDATE だけを失敗させる。その時点で通知が入っていることも、失敗の条件にする（INSERT が先に流れた証拠）
    await env.DB.prepare(
      `CREATE TRIGGER fail_grant BEFORE UPDATE OF is_admin ON users
       WHEN EXISTS (SELECT 1 FROM notifications WHERE recipient_id = NEW.id AND kind = 'admin_granted')
       BEGIN SELECT RAISE(ABORT, 'fail_grant'); END`,
    ).run();
    try {
      const res = await grantAdmin(target.user.id, admin.cookie);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ ok: false, error: "internal_server_error" });
    } finally {
      await env.DB.prepare("DROP TRIGGER fail_grant").run();
    }
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(await notificationsTo(target.user.id)).toEqual([]);
    expect(await userOf(target.user.id)).toEqual(target.user);
  });

  test("無効な人は 409 で、運営にならず、通知も入らない", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    await disable(target.user.id, admin.cookie);
    const res = await grantAdmin(target.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "member_disabled" });
    expect((await userOf(target.user.id)).isAdmin).toBe(false);
    expect(await notificationsTo(target.user.id)).toEqual([]);
  });

  test("存在しない ID は 404", async () => {
    const admin = await loginAsAdmin();
    const res = await grantAdmin(crypto.randomUUID(), admin.cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });
});

describe("POST /api/admin/members/:userId/revoke-admin", () => {
  test("次のリクエストから運営の API は 403。セッションは残り、メンバーの API は使える。ログには ID だけを残す", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const admin = await loginAsAdmin();
    const target = await login({ isAdmin: true, name: "桃 太郎" });

    const res = await revokeAdmin(target.user.id, admin.cookie);
    expect(res.status).toBe(200);
    const { member } = adminMemberActionResponseSchema.parse(await res.json());
    expect(member).toMatchObject({ id: target.user.id, isAdmin: false, disabledAt: null });

    expect((await send("GET", "/api/admin/members", target.cookie)).status).toBe(403);
    expect((await send("GET", "/api/tasks", target.cookie)).status).toBe(200);
    expect(await sessionCount(target.user.id)).toBe(1);
    expect(await notificationsTo(target.user.id)).toEqual([]);

    expect(log).toHaveBeenCalledTimes(1);
    const line = String(log.mock.calls[0]?.[0]);
    expect(line).toContain(admin.user.id);
    expect(line).toContain(target.user.id);
    expect(line).not.toContain("桃 太郎");
    expect(line).not.toContain(target.user.githubUsername);
  });

  test("無効な運営も外せる", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const admin = await loginAsAdmin();
    const target = await loginAsAdmin();
    await disable(target.user.id, admin.cookie);
    expect((await revokeAdmin(target.user.id, admin.cookie)).status).toBe(200);
    const after = await userOf(target.user.id);
    expect(after.isAdmin).toBe(false);
    expect(after.disabledAt).toEqual(expect.any(String));
  });

  test("自分自身は外せない（400）", async () => {
    const admin = await loginAsAdmin();
    const res = await revokeAdmin(admin.user.id, admin.cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "cannot_revoke_self" });
    expect(await userOf(admin.user.id)).toEqual(admin.user);
  });

  test("設定の運営は外せない（400）", async () => {
    const admin = await loginAsAdmin();
    const configured = await loginAsAdmin();
    const res = await requestWith(
      { ADMIN_GITHUB_IDS: String(configured.user.githubId) },
      "POST",
      `/api/admin/members/${configured.user.id}/revoke-admin`,
      admin.cookie,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "cannot_revoke_configured_admin" });
    expect(await userOf(configured.user.id)).toEqual(configured.user);
  });

  test("運営でなければ 409", async () => {
    const admin = await loginAsAdmin();
    const target = await loginAsMember();
    const res = await revokeAdmin(target.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "not_admin" });
  });

  test("存在しない ID は 404", async () => {
    const admin = await loginAsAdmin();
    const res = await revokeAdmin(crypto.randomUUID(), admin.cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });
});

describe("権限の確認（requireAdmin）を通ったあとに、操作した人が運営でなくなったとき", () => {
  type Action = "disable" | "enable" | "grant-admin" | "revoke-admin";
  const ACTIONS: Action[] = ["disable", "enable", "grant-admin", "revoke-admin"];
  const lose = {
    運営から外された: (id: string) =>
      env.DB.prepare("UPDATE users SET is_admin = 0 WHERE id = ?").bind(id).run(),
    無効にされた: (id: string) =>
      env.DB.prepare("UPDATE users SET disabled_at = ? WHERE id = ?")
        .bind(new Date().toISOString(), id)
        .run(),
  };
  const cases = ACTIONS.flatMap((action) =>
    (Object.keys(lose) as (keyof typeof lose)[]).map((how) => [action, how] as const),
  );

  /** その操作が、権限さえあれば通る相手。参加とセッションも持たせ、後始末が流れないことも見る */
  async function targetFor(action: Action) {
    const target = action === "revoke-admin" ? await loginAsAdmin() : await loginAsMember();
    if (action === "enable") await lose.無効にされた(target.user.id);
    const task = await insertTaskWithCapacity(5);
    const row = await insertProgress(task.id, target.user.id, "in_progress");
    return { id: target.user.id, row, user: await userOf(target.user.id) };
  }

  async function expectUntouched(target: Awaited<ReturnType<typeof targetFor>>) {
    expect(await userOf(target.id)).toEqual(target.user);
    expect(await sessionCount(target.id)).toBe(1);
    expect(await progressOf(target.row.id)).toEqual(target.row);
    expect(await notificationsTo(target.id)).toEqual([]);
  }

  /** 書き込みの batch が流れる直前に、一度だけ before を実行する D1。requireAdmin と、batch より前の読み取りは本物のまま通る */
  function dbWithHook(before: () => Promise<unknown>): D1Database {
    let done = false;
    return new Proxy(env.DB, {
      get(db, key) {
        if (key === "batch") {
          return async (statements: D1PreparedStatement[]) => {
            if (!done) {
              done = true;
              await before();
            }
            return db.batch(statements);
          };
        }
        const value: unknown = Reflect.get(db, key);
        return typeof value === "function" ? value.bind(db) : value;
      },
    });
  }

  test.each(cases)("%s: 書き込みの直前に%s なら、何も変えずに 403", async (action, how) => {
    const admin = await loginAsAdmin();
    const target = await targetFor(action);
    const hook = vi.fn(() => lose[how](admin.user.id));
    const res = await requestWith(
      { DB: dbWithHook(hook) },
      "POST",
      `/api/admin/members/${target.id}/${action}`,
      admin.cookie,
    );
    expect(hook).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "forbidden" });
    await expectUntouched(target);
  });

  test("無効な人への無効化でも、後始末（セッションの削除・参加を外す）を流さない", async () => {
    const admin = await loginAsAdmin();
    const target = await targetFor("enable");
    const res = await requestWith(
      { DB: dbWithHook(() => lose.運営から外された(admin.user.id)) },
      "POST",
      `/api/admin/members/${target.id}/disable`,
      admin.cookie,
    );
    expect(res.status).toBe(403);
    await expectUntouched(target);
  });

  /** requireAdmin が読んだあとに権限が変わった状態を作る。運営だったときの行を c.var.user に入れて、ルートを直接流す */
  function requestAsStale(user: UserRow, path: string, configuredIds = "") {
    const stale = new Hono<AppEnv>()
      .use(async (c, next) => {
        c.set("user", user);
        await next();
      })
      .route("/", adminMemberRoutes);
    return stale.request(path, { method: "POST" }, { ...env, ADMIN_GITHUB_IDS: configuredIds });
  }

  test.each(ACTIONS)(
    "%s: 書き込みより前の読み取りの時点で外れていれば、相手がいない・自分自身・設定の運営より先に 403",
    async (action) => {
      const admin = await loginAsAdmin();
      const configured = await loginAsAdmin();
      await lose.運営から外された(admin.user.id);
      for (const id of [configured.user.id, admin.user.id, crypto.randomUUID()]) {
        const res = await requestAsStale(
          admin.user,
          `/${id}/${action}`,
          String(configured.user.githubId),
        );
        expect(res.status).toBe(403);
        expect(await res.json()).toEqual({ ok: false, error: "forbidden" });
      }
      expect(await userOf(configured.user.id)).toEqual(configured.user);
    },
  );

  test("2 人の運営がほぼ同時にお互いを外しても、1 人は運営のまま残る", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const a = await loginAsAdmin();
    const b = await loginAsAdmin();
    // a の操作が権限の確認と読み取りを終えたところへ、b の操作が先に書き込む
    const res = await requestWith(
      { DB: dbWithHook(async () => revokeAdmin(a.user.id, b.cookie)) },
      "POST",
      `/api/admin/members/${b.user.id}/revoke-admin`,
      a.cookie,
    );
    expect(res.status).toBe(403);
    expect((await userOf(a.user.id)).isAdmin).toBe(false);
    expect((await userOf(b.user.id)).isAdmin).toBe(true);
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
