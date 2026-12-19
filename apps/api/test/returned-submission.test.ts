import type { MemberTaskDetail } from "@app/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { progress, tasks } from "../src/db/schema";
import { insertProgress, loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";
import { insertTask } from "./points-helpers";

// 差し戻し（#78）。承認待ちを、参加を続けたまま参加中に戻し、直してほしい点を本人に伝える

const db = drizzle(env.DB);

const returnPath = (progressId: string) => `/api/admin/progress/${progressId}/return`;
const returnWith = (progressId: string, body: unknown, cookie: string) =>
  sendJson("POST", returnPath(progressId), body, cookie);
const post = (path: string, cookie: string) =>
  request(path, { method: "POST", headers: { Cookie: cookie } });
const submissionPath = (taskId: string) => `/api/tasks/${taskId}/participation/submission`;

const rowOf = async (progressId: string) =>
  (await db.select().from(progress).where(eq(progress.id, progressId)))[0];

async function notificationsOf(taskId: string) {
  const { results } = await env.DB.prepare(
    "SELECT kind, recipient_id, title, body, points, created_by FROM notifications WHERE task_id = ? ORDER BY seq",
  )
    .bind(taskId)
    .all();
  return results;
}

async function detailOf(taskId: string, cookie: string) {
  const res = await send("GET", `/api/tasks/${taskId}`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as MemberTaskDetail;
}

async function setUp(status: "in_progress" | "submitted" | "completed" | "released" = "submitted") {
  const admin = await loginAsAdmin();
  const member = await loginAsMember();
  const task = await insertTask("部室の掃除");
  const row = await insertProgress(task.id, member.user.id, status);
  return { admin, member, task, row };
}

describe("POST /api/admin/progress/:progressId/return（差し戻し）", () => {
  test("承認待ちを参加中に戻し、直してほしい点を整えて残し、本人あての通知を 1 件作る", async () => {
    const { admin, member, task, row } = await setUp();
    const res = await returnWith(row.id, { reason: "  写真を\r\n足してください " }, admin.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, progressId: row.id, status: "in_progress" });

    const after = await rowOf(row.id);
    expect(after).toMatchObject({
      status: "in_progress",
      releasedReason: null,
      releasedNote: null,
      returnedNote: "写真を\n足してください",
    });
    expect(after?.returnedAt).toBe(after?.updatedAt);
    expect(await notificationsOf(task.id)).toEqual([
      {
        kind: "returned",
        recipient_id: member.user.id,
        title: "部室の掃除",
        body: null,
        points: null,
        created_by: admin.user.id,
      },
    ]);
    const list = await send("GET", "/api/notifications", member.cookie);
    expect(await list.json()).toMatchObject({ items: [{ kind: "returned", taskId: task.id }] });
  });

  test("満員・締め切り後でも枠は残り、ほかの人は入れず、本人は依頼し直して承認される", async () => {
    const { admin, member, task, row } = await setUp();
    await db
      .update(tasks)
      .set({ type: "contribution", capacity: 1, closesAt: "2020-01-01T00:00:00.000Z" })
      .where(eq(tasks.id, task.id));
    expect((await returnWith(row.id, { reason: "写真を足す" }, admin.cookie)).status).toBe(200);

    const other = await loginAsMember();
    const join = await request(`/api/tasks/${task.id}/participation`, {
      method: "POST",
      headers: { Cookie: other.cookie },
    });
    expect(join.status).toBe(409);
    expect((await post(submissionPath(task.id), member.cookie)).status).toBe(200);
    const approve = await post(`/api/admin/progress/${row.id}/approve`, admin.cookie);
    expect(approve.status).toBe(200);
  });

  test("本人の詳細には、参加中のあいだだけ直してほしい点が出る。取り下げるとまた出て、次の差し戻しで置き換わる", async () => {
    const { admin, member, task, row } = await setUp();
    expect((await detailOf(task.id, member.cookie)).adminReturn).toBeNull();
    await returnWith(row.id, { reason: "1 回目" }, admin.cookie);
    expect((await detailOf(task.id, member.cookie)).adminReturn).toEqual({
      returnedAt: (await rowOf(row.id))?.returnedAt,
      note: "1 回目",
    });

    await post(submissionPath(task.id), member.cookie);
    expect((await detailOf(task.id, member.cookie)).adminReturn).toBeNull();
    await send("DELETE", submissionPath(task.id), member.cookie);
    expect((await detailOf(task.id, member.cookie)).adminReturn?.note).toBe("1 回目");

    await post(submissionPath(task.id), member.cookie);
    await returnWith(row.id, { reason: "2 回目" }, admin.cookie);
    expect((await detailOf(task.id, member.cookie)).adminReturn?.note).toBe("2 回目");
    expect(await notificationsOf(task.id)).toHaveLength(2);
  });

  test("直してほしい点は、ほかのメンバーにも、ほかの人として見た運営にも返さない。参加し直したあとにも残らない", async () => {
    const { admin, member, task, row } = await setUp();
    await returnWith(row.id, { reason: "ひみつの指摘" }, admin.cookie);
    const other = await loginAsMember();
    await insertProgress(task.id, other.user.id, "in_progress");
    for (const cookie of [other.cookie, admin.cookie]) {
      expect((await detailOf(task.id, cookie)).adminReturn).toBeNull();
    }
    expect(await (await send("GET", "/api/tasks", member.cookie)).text()).not.toContain("ひみつ");

    await send("DELETE", `/api/tasks/${task.id}/participation`, member.cookie);
    await request(`/api/tasks/${task.id}/participation`, {
      method: "POST",
      headers: { Cookie: member.cookie },
    });
    expect((await detailOf(task.id, member.cookie)).adminReturn).toBeNull();
  });

  test.each([
    ["{}", {}, "理由は文字列で指定してください"],
    ["null", { reason: null }, "理由は文字列で指定してください"],
    ["空文字", { reason: "" }, "直してほしい点を入力してください"],
    ["空白と改行だけ", { reason: " \n　" }, "直してほしい点を入力してください"],
    ["201 文字", { reason: "あ".repeat(201) }, "理由は200文字以内にしてください"],
  ])("理由が %s なら 400 で、何も変えない", async (_, body, message) => {
    const { admin, task, row } = await setUp();
    const res = await returnWith(row.id, body, admin.cookie);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: { message: string }[] };
    expect(json.error).toBe("invalid_input");
    expect(json.issues.map((issue) => issue.message)).toEqual([message]);
    expect(await rowOf(row.id)).toMatchObject({ status: "submitted", returnedAt: null });
    expect(await notificationsOf(task.id)).toEqual([]);
  });

  test("200 文字は通り、本文のない POST は 415", async () => {
    const { admin, row } = await setUp();
    expect((await post(returnPath(row.id), admin.cookie)).status).toBe(415);
    expect((await returnWith(row.id, { reason: "あ".repeat(200) }, admin.cookie)).status).toBe(200);
  });

  test.each(["in_progress", "completed", "released"] as const)(
    "%s は差し戻せない（409 invalid_state）。通知も理由も残らない",
    async (status) => {
      const { admin, task, row } = await setUp(status);
      const res = await returnWith(row.id, { reason: "理由" }, admin.cookie);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, error: "invalid_state" });
      expect(await rowOf(row.id)).toMatchObject({ status, returnedNote: null });
      expect(await notificationsOf(task.id)).toEqual([]);
    },
  );

  test("2 人の運営が同時に差し戻すと、1 人だけが成功し、通知は 1 件", async () => {
    const { admin, task, row } = await setUp();
    const other = await loginAsAdmin();
    const results = await Promise.all([
      returnWith(row.id, { reason: "A" }, admin.cookie),
      returnWith(row.id, { reason: "B" }, other.cookie),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await notificationsOf(task.id)).toHaveLength(1);
  });

  test("自分の分は 403、ない ID は 404、メンバーは 403、未ログインは 401", async () => {
    const { admin, member, task, row } = await setUp();
    const own = await insertProgress(task.id, admin.user.id, "submitted");
    const mine = await returnWith(own.id, { reason: "理由" }, admin.cookie);
    expect(mine.status).toBe(403);
    expect(await mine.json()).toEqual({ ok: false, error: "own_progress" });
    expect((await returnWith(crypto.randomUUID(), { reason: "理由" }, admin.cookie)).status).toBe(
      404,
    );
    expect((await returnWith(row.id, { reason: "理由" }, member.cookie)).status).toBe(403);
    expect((await returnWith(row.id, { reason: "理由" }, "")).status).toBe(401);
    expect(await rowOf(row.id)).toMatchObject({ status: "submitted" });
  });
});
