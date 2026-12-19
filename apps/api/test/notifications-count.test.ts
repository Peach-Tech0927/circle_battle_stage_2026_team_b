import { UNREAD_COUNT_CAP } from "@app/shared";
import { describe, expect, test } from "vitest";
import { notificationReads, notifications } from "../src/db/schema";
import { catchUpNotifications, insertMany, loginAsMember, send } from "./helpers";

// 未読の件数（GET /api/notifications/unread-count、#61）の上限と、調べる量が多い場合。
// 多くの行を入れるので、ほかの通知のテストとは別のファイルにする（D1 はファイルごとに空から始まる）

async function unreadCount(cookie: string): Promise<number> {
  const res = await send("GET", "/api/notifications/unread-count", cookie);
  expect(res.status).toBe(200);
  return ((await res.json()) as { count: number }).count;
}

/** 全員向けのお知らせを n 件まとめて入れ、入れた行の ID を返す */
async function insertAnnouncements(n: number): Promise<string[]> {
  const now = new Date().toISOString();
  const rows = Array.from({ length: n }, (_, i) => ({
    id: crypto.randomUUID(),
    kind: "announcement" as const,
    title: `お知らせ${i}`,
    body: "本文",
    createdAt: now,
    updatedAt: now,
  }));
  await insertMany(notifications, rows);
  return rows.map((row) => row.id);
}

describe("未読の件数の上限と量", () => {
  test(`上限の ${UNREAD_COUNT_CAP} 件で切れる`, async () => {
    const member = await loginAsMember();
    await catchUpNotifications(member.user.id);
    await insertAnnouncements(UNREAD_COUNT_CAP + 5);
    expect(await unreadCount(member.cookie)).toBe(UNREAD_COUNT_CAP);
  });

  test("境界より後に、1 件ずつ既読にした通知が多数あっても、件数は正しい", async () => {
    const member = await loginAsMember();
    await catchUpNotifications(member.user.id);
    const ids = await insertAnnouncements(300);
    // 最後の 7 件だけ未読に残す
    const readAt = new Date().toISOString();
    await insertMany(
      notificationReads,
      ids
        .slice(0, 293)
        .map((notificationId) => ({ userId: member.user.id, notificationId, readAt })),
    );
    expect(await unreadCount(member.cookie)).toBe(7);
  });
});
