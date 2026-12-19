import type { TimelineItem, TimelineResponse } from "@app/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { tasks } from "../src/db/schema";
import { insertGrant, insertProgress, insertReversal, loginAsMember, send } from "./helpers";
import { grantTo, insertTask } from "./points-helpers";

// タイムライン（/api/timeline）。全員の行が対象なので、
// テストでは全ページをたどったうえで、そのテストで作ったユーザーの行だけを見て確かめる

async function getPage(cookie: string, cursor?: string) {
  const query = cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  const res = await send("GET", `/api/timeline${query}`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as TimelineResponse;
}

/** 最初のページから最後までたどり、すべての行を返す */
async function readAll(cookie: string) {
  const items: TimelineItem[] = [];
  let cursor: string | undefined;
  // 終わらない不具合があってもテストが止まるよう、ページ数に上限を付ける
  for (let pages = 0; pages < 100; pages++) {
    const page = await getPage(cookie, cursor);
    expect(page.items.length).toBeLessThanOrEqual(30);
    items.push(...page.items);
    if (page.nextCursor === null) return items;
    cursor = page.nextCursor;
  }
  throw new Error("ページが終わりませんでした");
}

/** created_at DESC, id DESC の並び */
const newestFirst = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
  a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1;

describe("GET /api/timeline", () => {
  test("未ログインは 401", async () => {
    expect((await send("GET", "/api/timeline")).status).toBe(401);
  });

  test("不正なカーソルは 400", async () => {
    const { cookie } = await loginAsMember();
    for (const cursor of [
      "abc",
      "2026-01-01T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z_",
      "2026-01-01T00:00:00Z_id",
      "2026-01-01_id",
      "2026-01-01T00:00:00.000Z_a'b",
      // 形は合っていても実在しない日時
      "2026-99-99T99:99:99.999Z_id",
      "2026-02-30T00:00:00.000Z_id",
    ]) {
      const res = await send("GET", `/api/timeline?cursor=${encodeURIComponent(cursor)}`, cookie);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "invalid_cursor" });
    }
  });

  test("取り消しの行と取り消された付与は出ず、再付与は新しい付与だけが出る。タスク名は付与時点のもの", async () => {
    const viewer = await loginAsMember();
    const member = await loginAsMember();
    const other = await loginAsMember();

    // 付与 → 取り消し → 同じ進捗で再付与
    const task = await insertTask("最初の名前");
    const progressRow = await insertProgress(task.id, member.user.id, "completed");
    const first = await insertGrant(progressRow, 10, {
      createdAt: "2026-03-01T00:00:00.000Z",
      taskTitle: "最初の名前",
    });
    await insertReversal(first, { createdAt: "2026-03-02T00:00:00.000Z" });
    const regrant = await insertGrant(progressRow, 12, {
      createdAt: "2026-03-03T00:00:00.000Z",
      taskTitle: "最初の名前",
    });
    const otherGrant = await grantTo(other.user.id, 5, "2026-03-02T12:00:00.000Z", "別のタスク");
    // あとでタスク名を変えても、タイムラインの表示は変わらない
    await drizzle(env.DB).update(tasks).set({ title: "変えた名前" }).where(eq(tasks.id, task.id));

    const mine = (await readAll(viewer.cookie)).filter((item) =>
      [member.user.id, other.user.id].includes(item.user.id),
    );
    expect(mine).toEqual([
      {
        id: regrant.id,
        user: {
          id: member.user.id,
          githubUsername: member.user.githubUsername,
          name: null,
          avatarUrl: null,
        },
        reason: "task",
        taskId: task.id,
        taskTitle: "最初の名前",
        points: 12,
        createdAt: "2026-03-03T00:00:00.000Z",
      },
      {
        id: otherGrant.id,
        user: {
          id: other.user.id,
          githubUsername: other.user.githubUsername,
          name: null,
          avatarUrl: null,
        },
        reason: "task",
        taskId: expect.any(String),
        taskTitle: "別のタスク",
        points: 5,
        createdAt: "2026-03-02T12:00:00.000Z",
      },
    ]);
    // 余計な項目（運営かどうかなど）がない
    for (const item of mine) {
      expect(Object.keys(item).sort()).toEqual(
        ["createdAt", "id", "points", "reason", "taskId", "taskTitle", "user"].sort(),
      );
      expect(Object.keys(item.user).sort()).toEqual(
        ["avatarUrl", "githubUsername", "id", "name"].sort(),
      );
    }
  });

  test("30 件ずつ区切り、同じ created_at の行があっても、カーソルで重複も抜けもなく続きが取れる", async () => {
    const viewer = await loginAsMember();
    const members = await Promise.all([loginAsMember(), loginAsMember(), loginAsMember()]);
    const ids = members.map((m) => m.user.id);
    const expected: { id: string; createdAt: string }[] = [];
    // 40 行は同じ日時。ほかのテストの行より新しくして、最初のページがこのテストの行で埋まるようにする
    for (let i = 0; i < 40; i++) {
      const row = await grantTo(ids[i % 3] ?? "", 1, "2099-01-01T00:00:00.000Z");
      expected.push(row);
    }
    for (let i = 0; i < 25; i++) {
      const createdAt = new Date(Date.parse("2098-01-01T00:00:00.000Z") + i * 1000).toISOString();
      expected.push(await grantTo(ids[i % 3] ?? "", 2, createdAt));
    }
    expected.sort(newestFirst);

    const firstPage = await getPage(viewer.cookie);
    expect(firstPage.items).toHaveLength(30);
    expect(firstPage.nextCursor).not.toBeNull();
    expect(firstPage.items.map((item) => item.id)).toEqual(expected.slice(0, 30).map((e) => e.id));

    const all = await readAll(viewer.cookie);
    // ページをまたいで同じ行が 2 回出ない
    expect(new Set(all.map((item) => item.id)).size).toBe(all.length);
    // 全体も新しい順に並んでいる
    expect([...all].sort(newestFirst).map((item) => item.id)).toEqual(all.map((item) => item.id));
    const mine = all.filter((item) => ids.includes(item.user.id));
    expect(mine.map((item) => item.id)).toEqual(expected.map((e) => e.id));
  });

  test("最初のページを読んだあとに取り消しがあっても、続きのページで抜けが出ない", async () => {
    const viewer = await loginAsMember();
    const member = await loginAsMember();
    const grants = [];
    // ほかのテストの行より新しい 35 行
    for (let i = 0; i < 35; i++) {
      const createdAt = new Date(Date.parse("2100-01-01T00:00:00.000Z") + i * 1000).toISOString();
      grants.push(await grantTo(member.user.id, 1, createdAt));
    }
    const expected = [...grants].sort(newestFirst);

    const firstPage = await getPage(viewer.cookie);
    expect(firstPage.items.map((item) => item.id)).toEqual(expected.slice(0, 30).map((e) => e.id));
    // 1 ページ目に出た行を取り消す。何件目から、で続きを取ると、ここで 1 行ずれて抜けが出る
    const shown = expected[0];
    if (!shown) throw new Error("unreachable");
    await insertReversal(shown, { createdAt: "2100-02-01T00:00:00.000Z" });

    const secondPage = await getPage(viewer.cookie, firstPage.nextCursor ?? undefined);
    expect(secondPage.items.slice(0, 5).map((item) => item.id)).toEqual(
      expected.slice(30, 35).map((e) => e.id),
    );
  });
});
