import { env } from "cloudflare:workers";
import { NOTIFICATION_PAGE_SIZE } from "@app/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  catchUpNotifications,
  insertNotification,
  login,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
  sendJson,
} from "./helpers";
import { freezeTime, insertTask } from "./points-helpers";

// メンバー向けの通知の API（/api/notifications、#61）。
// D1 は同じファイルの中で共有され、全員向けの通知は全員に見える。件数を確かめるテストは、
// 利用者を作った直後に catchUpNotifications で境界を今の最大の seq に合わせ（初めてのログインと同じ状態）、前のテストの通知を数えない

afterEach(() => vi.useRealTimers());

/** どこにもない ID。UUID の形はしているので、形ではなく「ない」ことで 404 になる */
const missingId = "00000000-0000-4000-8000-000000000000";

type Item = {
  id: string;
  kind: string;
  title: string;
  points: number | null;
  taskId: string | null;
  createdAt: string;
  read: boolean;
};
type ListBody = { items: Item[]; nextCursor: string | null };

/** 境界を今に合わせたメンバー（ほかのテストの通知が未読に入らない） */
async function freshMember() {
  const member = await loginAsMember();
  await catchUpNotifications(member.user.id);
  return member;
}

const post = (path: string, cookie?: string) =>
  request(path, { method: "POST", headers: cookie ? { Cookie: cookie } : {} });

async function list(cookie: string, cursor?: string): Promise<ListBody> {
  const res = await send(
    "GET",
    `/api/notifications${cursor === undefined ? "" : `?cursor=${cursor}`}`,
    cookie,
  );
  expect(res.status).toBe(200);
  return (await res.json()) as ListBody;
}

/** 続きをすべてたどって、見える通知を全部集める */
async function listAll(cookie: string): Promise<Item[]> {
  const items: Item[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < 100; i++) {
    const page = await list(cookie, cursor);
    expect(page.items.length).toBeLessThanOrEqual(NOTIFICATION_PAGE_SIZE);
    items.push(...page.items);
    if (page.nextCursor === null) return items;
    cursor = page.nextCursor;
  }
  throw new Error("続きが終わりませんでした");
}

async function unreadCount(cookie: string): Promise<number> {
  const res = await send("GET", "/api/notifications/unread-count", cookie);
  expect(res.status).toBe(200);
  return ((await res.json()) as { count: number }).count;
}

/** その人に見える通知の ID を、新しい順に DB から直接読む（一覧の正解） */
async function visibleIds(userId: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT id FROM notifications WHERE recipient_id IS NULL OR recipient_id = ? ORDER BY seq DESC",
  )
    .bind(userId)
    .all<{ id: string }>();
  return results.map((row) => row.id);
}

/** 本人あての通知を 1 件入れる（タスクも一緒に作る） */
async function insertPersonal(recipientId: string, kind: "approved" | "rejected" = "approved") {
  const task = await insertTask("掃除");
  return insertNotification({ kind, recipientId, taskId: task.id, title: task.title });
}

describe("未ログインは 401", () => {
  test.each([
    ["GET", "/api/notifications"],
    ["GET", "/api/notifications/unread-count"],
    ["GET", `/api/notifications/${missingId}`],
    ["POST", `/api/notifications/${missingId}/read`],
    ["POST", "/api/notifications/read-all"],
  ] as const)("%s %s", async (method, path) => {
    const res = method === "GET" ? await send("GET", path) : await post(path);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });
});

describe("GET /api/notifications（一覧）", () => {
  test("1 件の形は決まった項目だけで、書いた運営・宛先・通し番号・本文を返さない", async () => {
    const admin = await loginAsAdmin();
    const member = await freshMember();
    const task = await insertTask("部室の掃除");
    const row = await insertNotification({
      kind: "approved",
      recipientId: member.user.id,
      taskId: task.id,
      title: task.title,
      points: 30,
      createdBy: admin.user.id,
    });
    const { items } = await list(member.cookie);
    expect(items[0]).toEqual({
      id: row.id,
      kind: "approved",
      title: "部室の掃除",
      points: 30,
      taskId: task.id,
      createdAt: row.createdAt,
      read: false,
    });
  });

  test("全員向けと本人あてが seq の新しい順に混ざり、ほかの人あては見えない", async () => {
    const member = await freshMember();
    const other = await freshMember();
    const a = await insertNotification({ title: "全員1" });
    const b = await insertPersonal(member.user.id);
    const hidden = await insertPersonal(other.user.id);
    const c = await insertNotification({ title: "全員2" });
    const d = await insertPersonal(member.user.id, "rejected");

    const ids = (await list(member.cookie)).items.map((item) => item.id);
    expect(ids.slice(0, 4)).toEqual([d.id, c.id, b.id, a.id]);
    expect(ids).not.toContain(hidden.id);
  });

  test("続きを取っても抜けと重複がない（本人あてだけが 1 ページを大きく超える場合）", async () => {
    const member = await freshMember();
    for (let i = 0; i < 30; i++) {
      await insertPersonal(member.user.id);
      if (i % 10 === 0) await insertNotification({ title: `全員${i}` });
    }
    const items = await listAll(member.cookie);
    expect(items.map((item) => item.id)).toEqual(await visibleIds(member.user.id));
  });

  test("続きを取っても抜けと重複がない（全員向けだけが 1 ページを大きく超える場合）", async () => {
    const member = await freshMember();
    await insertPersonal(member.user.id);
    for (let i = 0; i < 25; i++) await insertNotification({ title: `全員${i}` });
    await insertPersonal(member.user.id);
    const items = await listAll(member.cookie);
    expect(items.map((item) => item.id)).toEqual(await visibleIds(member.user.id));
  });

  test("nextCursor は返した最後の行の seq", async () => {
    const member = await freshMember();
    for (let i = 0; i < NOTIFICATION_PAGE_SIZE + 1; i++) await insertPersonal(member.user.id);
    const page = await list(member.cookie);
    expect(page.items).toHaveLength(NOTIFICATION_PAGE_SIZE);
    const last = page.items.at(-1);
    const row = await env.DB.prepare("SELECT seq FROM notifications WHERE id = ?")
      .bind(last?.id)
      .first<{ seq: number }>();
    expect(page.nextCursor).toBe(String(row?.seq));
  });

  test.each(["0", "abc", "-1", "1.5", "99999999999999999"])(
    "不正なカーソル %s は 400 invalid_cursor",
    async (cursor) => {
      const { cookie } = await loginAsMember();
      const res = await send("GET", `/api/notifications?cursor=${cursor}`, cookie);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "invalid_cursor" });
    },
  );

  test("知らないクエリのキー（?cursro=）は 400 invalid_cursor", async () => {
    const { cookie } = await loginAsMember();
    const res = await send("GET", "/api/notifications?cursro=123", cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_cursor" });
  });

  test("read は、境界以前か既読の行があれば true。未読の数は件数の API と一致する", async () => {
    const before = await insertNotification({ title: "入る前" });
    const member = await freshMember();
    const a = await insertNotification({ title: "あと1" });
    const b = await insertPersonal(member.user.id);
    expect((await post(`/api/notifications/${a.id}/read`, member.cookie)).status).toBe(200);

    const items = await listAll(member.cookie);
    const readOf = (id: string) => items.find((item) => item.id === id)?.read;
    expect(readOf(before.id)).toBe(true);
    expect(readOf(a.id)).toBe(true);
    expect(readOf(b.id)).toBe(false);
    expect(items.filter((item) => !item.read)).toHaveLength(await unreadCount(member.cookie));
  });
});

describe("GET /api/notifications/unread-count（未読の件数）", () => {
  test("入る前の全員向けは数えず、あとの全員向けと本人あてを数え、ほかの人あては数えない", async () => {
    await insertNotification({ title: "入る前" });
    const member = await freshMember();
    const other = await freshMember();
    expect(await unreadCount(member.cookie)).toBe(0);
    await insertNotification({ title: "全員" });
    await insertPersonal(member.user.id);
    await insertPersonal(other.user.id);
    expect(await unreadCount(member.cookie)).toBe(2);
    expect(await unreadCount(other.cookie)).toBe(2);
  });

  test("自分が書いたお知らせは、書いた本人には既読で、ほかの人には未読", async () => {
    const admin = await loginAsAdmin();
    await catchUpNotifications(admin.user.id);
    const member = await freshMember();
    const res = await sendJson(
      "POST",
      "/api/admin/notifications",
      { title: "部会", body: "休みです" },
      admin.cookie,
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(await unreadCount(admin.cookie)).toBe(0);
    expect(await unreadCount(member.cookie)).toBe(1);
    expect((await list(admin.cookie)).items.find((item) => item.id === id)?.read).toBe(true);
  });
});

describe("POST /api/notifications/:id/read（1 件の既読）", () => {
  test("既読にでき、2 回送っても 200 で、既読の行は 1 行だけ", async () => {
    const member = await freshMember();
    const row = await insertNotification();
    expect(await unreadCount(member.cookie)).toBe(1);
    for (let i = 0; i < 2; i++) {
      const res = await post(`/api/notifications/${row.id}/read`, member.cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
    }
    expect(await unreadCount(member.cookie)).toBe(0);
    const reads = await env.DB.prepare(
      "SELECT count(*) AS n FROM notification_reads WHERE user_id = ? AND notification_id = ?",
    )
      .bind(member.user.id, row.id)
      .first<{ n: number }>();
    expect(reads?.n).toBe(1);
  });

  test("自動の通知（全員向けのタスクの公開・本人あての承認）も既読にできる", async () => {
    const member = await freshMember();
    const task = await insertTask("公開");
    const published = await insertNotification({
      kind: "task_published",
      taskId: task.id,
      title: task.title,
    });
    const approved = await insertPersonal(member.user.id);
    expect(await unreadCount(member.cookie)).toBe(2);
    expect((await post(`/api/notifications/${published.id}/read`, member.cookie)).status).toBe(200);
    expect((await post(`/api/notifications/${approved.id}/read`, member.cookie)).status).toBe(200);
    expect(await unreadCount(member.cookie)).toBe(0);
  });

  test("ほかの人あての通知とない ID は、同じ 404 で、既読の行も入らない", async () => {
    const member = await freshMember();
    const other = await freshMember();
    const hidden = await insertPersonal(other.user.id);
    for (const id of [hidden.id, missingId]) {
      const res = await post(`/api/notifications/${id}/read`, member.cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
    const reads = await env.DB.prepare(
      "SELECT count(*) AS n FROM notification_reads WHERE user_id = ?",
    )
      .bind(member.user.id)
      .first<{ n: number }>();
    expect(reads?.n).toBe(0);
    expect(await unreadCount(other.cookie)).toBe(1);
  });

  test("ほかのサイトからの POST は 403 bad_origin", async () => {
    const member = await freshMember();
    const row = await insertNotification();
    const res = await request(`/api/notifications/${row.id}/read`, {
      method: "POST",
      headers: { Cookie: member.cookie, Origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
  });
});

describe("POST /api/notifications/read-all（すべて既読）", () => {
  test("全員向けも本人あても既読になり、ユーザーの updated_at は変わらない", async () => {
    const member = await freshMember();
    await insertNotification();
    await insertPersonal(member.user.id);
    expect(await unreadCount(member.cookie)).toBe(2);
    const res = await post("/api/notifications/read-all", member.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(await unreadCount(member.cookie)).toBe(0);
    const user = await env.DB.prepare("SELECT updated_at FROM users WHERE id = ?")
      .bind(member.user.id)
      .first<{ updated_at: string }>();
    expect(user?.updated_at).toBe(member.user.updatedAt);
  });

  test("あとから書き込まれた通知は、created_at が read-all より前の値でも、同じミリ秒でも未読", async () => {
    freezeTime("2026-12-19T03:00:00.000Z");
    const member = await freshMember();
    await insertNotification();
    expect((await post("/api/notifications/read-all", member.cookie)).status).toBe(200);
    expect(await unreadCount(member.cookie)).toBe(0);

    const older = await insertNotification({ createdAt: "2026-12-19T02:59:59.999Z" });
    const sameMs = await insertNotification({ createdAt: "2026-12-19T03:00:00.000Z" });
    expect(await unreadCount(member.cookie)).toBe(2);
    const items = (await list(member.cookie)).items;
    expect(items.find((item) => item.id === older.id)?.read).toBe(false);
    expect(items.find((item) => item.id === sameMs.id)?.read).toBe(false);
  });

  test("いちばん新しい通知を消したあとに作った通知も未読（番号を使い回さない）", async () => {
    const member = await freshMember();
    const newest = await insertNotification();
    expect((await post("/api/notifications/read-all", member.cookie)).status).toBe(200);
    await env.DB.prepare("DELETE FROM notifications WHERE id = ?").bind(newest.id).run();

    const next = await insertNotification();
    expect(next.seq).toBeGreaterThan(newest.seq);
    expect(await unreadCount(member.cookie)).toBe(1);
  });

  test("境界は戻らない（2 回押しても、あとから来た通知は未読のまま数える）", async () => {
    const member = await freshMember();
    await post("/api/notifications/read-all", member.cookie);
    await post("/api/notifications/read-all", member.cookie);
    await insertNotification();
    expect(await unreadCount(member.cookie)).toBe(1);
  });
});

describe("GET /api/notifications/:id（お知らせの詳細）", () => {
  test("お知らせを返し、書いた運営は返さない。GET では既読にしない", async () => {
    const admin = await loginAsAdmin();
    const member = await freshMember();
    const row = await insertNotification({
      title: "部会",
      body: "休みです\nよろしく",
      createdBy: admin.user.id,
    });
    for (let i = 0; i < 2; i++) {
      const res = await send("GET", `/api/notifications/${row.id}`, member.cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        id: row.id,
        title: "部会",
        body: "休みです\nよろしく",
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        read: false,
      });
    }
    await post(`/api/notifications/${row.id}/read`, member.cookie);
    const res = await send("GET", `/api/notifications/${row.id}`, member.cookie);
    expect(((await res.json()) as { read: boolean }).read).toBe(true);
  });

  test("自動の通知の ID・ほかの人あての ID・ない ID は、どれも同じ 404", async () => {
    const member = await freshMember();
    const other = await login();
    const task = await insertTask("公開");
    const published = await insertNotification({
      kind: "task_published",
      taskId: task.id,
      title: task.title,
    });
    const mine = await insertPersonal(member.user.id);
    const others = await insertPersonal(other.user.id);
    for (const id of [published.id, mine.id, others.id, missingId]) {
      const res = await send("GET", `/api/notifications/${id}`, member.cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
  });
});

describe("users の新しい列（notifications_read_seq）を応答に出さない", () => {
  test("/api/me/summary の user に境界の列は入らない", async () => {
    const member = await freshMember();
    const res = await send("GET", "/api/me/summary", member.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { user: Record<string, unknown> };
    expect(Object.keys(body.user).sort()).toEqual(
      ["avatarUrl", "githubUsername", "id", "isAdmin", "name"].sort(),
    );
  });
});
