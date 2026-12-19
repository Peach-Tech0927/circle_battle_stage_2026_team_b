import {
  type AdminParticipantsResponse,
  LIST_LIMIT,
  adminParticipantsResponseSchema,
} from "@app/shared";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { progress } from "../src/db/schema";
import { insertProgress, loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";
import { insertTask } from "./points-helpers";

// 運営が承認を判断するための情報（#78 の段階 3）。承認待ちの件数と、参加者の一覧の説明・最後の差し戻し・外れた記録

const db = drizzle(env.DB);

async function countOf(cookie: string): Promise<number> {
  const res = await send("GET", "/api/admin/submissions/count", cookie);
  expect(res.status).toBe(200);
  return ((await res.json()) as { count: number }).count;
}

async function participantsOf(taskId: string, cookie: string): Promise<AdminParticipantsResponse> {
  const res = await send("GET", `/api/admin/tasks/${taskId}/participants`, cookie);
  expect(res.status).toBe(200);
  return adminParticipantsResponseSchema.parse(await res.json());
}

describe("GET /api/admin/submissions/count（承認待ちの件数）", () => {
  test("承認待ちだけを数え、差し戻すと減る", async () => {
    const admin = await loginAsAdmin();
    const before = await countOf(admin.cookie);
    const task = await insertTask("部室の掃除");
    const rows = [];
    for (const status of [
      "submitted",
      "submitted",
      "in_progress",
      "completed",
      "released",
    ] as const) {
      const member = await loginAsMember();
      rows.push(await insertProgress(task.id, member.user.id, status));
    }
    expect(await countOf(admin.cookie)).toBe(before + 2);
    await sendJson(
      "POST",
      `/api/admin/progress/${rows[0]!.id}/return`,
      { reason: "直して" },
      admin.cookie,
    );
    expect(await countOf(admin.cookie)).toBe(before + 1);
  });

  test("メンバーは 403、未ログインは 401", async () => {
    const member = await loginAsMember();
    expect((await send("GET", "/api/admin/submissions/count", member.cookie)).status).toBe(403);
    expect((await send("GET", "/api/admin/submissions/count", "")).status).toBe(401);
  });
});

describe("GET /api/admin/tasks/:taskId/participants の説明・差し戻し・外れた記録", () => {
  test("タスクの説明を返す。外れた人がいなければ released は空", async () => {
    const admin = await loginAsAdmin();
    const task = await insertTask("部室の掃除");
    const body = await participantsOf(task.id, admin.cookie);
    expect(body.task.description).toBe(task.description);
    expect(body).toMatchObject({ participants: [], released: [], releasedTruncated: false });
  });

  test("最後の差し戻しを、出し直して承認待ちになったあとも返す。差し戻していない人は null", async () => {
    const admin = await loginAsAdmin();
    const [member, other] = [await loginAsMember(), await loginAsMember()];
    const task = await insertTask("部室の掃除");
    const row = await insertProgress(task.id, member.user.id, "submitted");
    const otherRow = await insertProgress(task.id, other.user.id, "submitted");
    const path = `/api/admin/progress/${row.id}/return`;
    expect((await sendJson("POST", path, { reason: "写真を足して" }, admin.cookie)).status).toBe(
      200,
    );
    const again = await request(`/api/tasks/${task.id}/participation/submission`, {
      method: "POST",
      headers: { Cookie: member.cookie },
    });
    expect(again.status).toBe(200);

    const { participants } = await participantsOf(task.id, admin.cookie);
    const byId = new Map(participants.map((p) => [p.progressId, p]));
    expect(byId.get(row.id)).toMatchObject({
      status: "submitted",
      lastReturn: { note: "写真を足して", returnedAt: expect.any(String) },
    });
    expect(byId.get(otherRow.id)?.lastReturn).toBeNull();
  });

  test("外れた記録は、辞退と運営が外したものを分け、理由つきで新しい順に返す。参加し直して外れた分も別に並ぶ", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await insertTask("部室の掃除");
    const at = (minute: number) => `2026-12-01T00:0${minute}:00.000Z`;
    const base = { taskId: task.id, userId: member.user.id, status: "released" as const };
    const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()] as const;
    await db.insert(progress).values([
      { ...base, id: ids[0], releasedReason: "member", createdAt: at(0), updatedAt: at(1) },
      {
        ...base,
        id: ids[1],
        releasedReason: "admin",
        releasedNote: "連絡がつかないため",
        createdAt: at(2),
        updatedAt: at(3),
      },
      // 理由を書かなかったとき・メンバーの無効化で外れたとき
      { ...base, id: ids[2], releasedReason: "admin", createdAt: at(4), updatedAt: at(5) },
    ]);
    const now = await insertProgress(task.id, member.user.id, "in_progress");
    // ほかのタスクの記録は混ざらない
    await insertProgress((await insertTask("別のタスク")).id, member.user.id, "released");

    const body = await participantsOf(task.id, admin.cookie);
    expect(body.participants.map((p) => p.progressId)).toEqual([now.id]);
    expect(
      body.released.map(({ progressId, releasedReason, note, joinedAt, releasedAt, user }) => [
        progressId,
        releasedReason,
        note,
        joinedAt,
        releasedAt,
        user.id,
      ]),
    ).toEqual([
      [ids[2], "admin", null, at(4), at(5), member.user.id],
      [ids[1], "admin", "連絡がつかないため", at(2), at(3), member.user.id],
      [ids[0], "member", null, at(0), at(1), member.user.id],
    ]);
  });

  test("外れた記録は新しい順に LIST_LIMIT 件で切り、切ったことを伝える", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await insertTask("部室の掃除");
    const start = Date.parse("2026-12-01T00:00:00.000Z");
    const rows = Array.from({ length: LIST_LIMIT + 1 }, (_, i) => ({
      id: crypto.randomUUID(),
      taskId: task.id,
      userId: member.user.id,
      status: "released" as const,
      releasedReason: "member" as const,
      createdAt: new Date(start + i * 1000).toISOString(),
      updatedAt: new Date(start + i * 1000).toISOString(),
    }));
    // D1 は 1 つの文に渡せる値が 100 個までなので、分けて入れる
    for (let i = 0; i < rows.length; i += 10) {
      await db.insert(progress).values(rows.slice(i, i + 10));
    }
    const body = await participantsOf(task.id, admin.cookie);
    expect(body.released).toHaveLength(LIST_LIMIT);
    expect(body.releasedTruncated).toBe(true);
    expect(body.released[0]?.progressId).toBe(rows.at(-1)?.id);
    expect(body.released.some((r) => r.progressId === rows[0]?.id)).toBe(false);
  });
});
