import type { MemberTaskDetail, MySummaryResponse, TimelineResponse } from "@app/shared";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { pointEntries } from "../src/db/schema";
import { insertProgress, loginAsAdmin, loginAsMember, request, send } from "./helpers";
import { insertTask } from "./points-helpers";

// メンバーの動線（#78 の段階 4）。獲得の行からタスクへ移るための taskId と、承認を取り消されたことの知らせ

const post = async (path: string, cookie: string) => {
  const res = await request(path, { method: "POST", headers: { Cookie: cookie } });
  expect(res.status, path).toBe(200);
  return (await res.json()) as { entry?: { id: string } };
};
const get = async <T>(path: string, cookie: string) => {
  const res = await send("GET", path, cookie);
  expect(res.status, path).toBe(200);
  return (await res.json()) as T;
};

async function approved() {
  const admin = await loginAsAdmin();
  const member = await loginAsMember();
  const task = await insertTask("部室の掃除");
  const row = await insertProgress(task.id, member.user.id, "submitted");
  const { entry } = await post(`/api/admin/progress/${row.id}/approve`, admin.cookie);
  return { admin, member, task, row, entryId: entry!.id };
}

describe("獲得の行の taskId", () => {
  test("みんなの獲得・本人の履歴・ほかの人の履歴が、付与と取り消しの行のタスクの ID を返す", async () => {
    const { admin, member, task, entryId } = await approved();
    const timeline = await get<TimelineResponse>("/api/timeline", admin.cookie);
    expect(timeline.items.find((item) => item.id === entryId)?.taskId).toBe(task.id);
    const profile = await get<{ history: TimelineResponse }>(
      `/api/users/${member.user.id}`,
      admin.cookie,
    );
    expect(profile.history.items.map((item) => item.taskId)).toEqual([task.id]);

    await post(`/api/admin/point-entries/${entryId}/reverse`, admin.cookie);
    const summary = await get<MySummaryResponse>("/api/me/summary", member.cookie);
    expect(summary.history.items.map((item) => [item.reason, item.taskId])).toEqual([
      ["reversal", task.id],
      ["task", task.id],
    ]);
    // 同じ batch で読む取り組み中のタスクと、列を取り違えない
    expect(summary.activeTasks.map((item) => item.task.id)).toEqual([task.id]);
  });

  test("タスクに結び付かない修正の行は null", async () => {
    const member = await loginAsMember();
    await drizzle(env.DB).insert(pointEntries).values({
      id: crypto.randomUUID(),
      userId: member.user.id,
      points: 5,
      reason: "adjustment",
      taskTitle: "",
      dedupeKey: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    });
    const summary = await get<MySummaryResponse>("/api/me/summary", member.cookie);
    expect(summary.history.items.map((item) => item.taskId)).toEqual([null]);
  });
});

describe("タスクの詳細の approvalReversedAt", () => {
  const detail = (taskId: string, cookie: string) =>
    get<MemberTaskDetail>(`/api/tasks/${taskId}`, cookie);

  test("承認を取り消された本人の承認待ちにだけ入り、取り下げて依頼し直すと消える", async () => {
    const { admin, member, task, entryId } = await approved();
    expect((await detail(task.id, member.cookie)).approvalReversedAt).toBeNull();

    await post(`/api/admin/point-entries/${entryId}/reverse`, admin.cookie);
    const after = await detail(task.id, member.cookie);
    expect(after.myProgress?.status).toBe("submitted");
    expect(after.approvalReversedAt).toBe(after.myProgress?.updatedAt);

    // ほかの承認待ちの人には出ない
    const other = await loginAsMember();
    await insertProgress(task.id, other.user.id, "submitted");
    expect((await detail(task.id, other.cookie)).approvalReversedAt).toBeNull();

    const submission = `/api/tasks/${task.id}/participation/submission`;
    await send("DELETE", submission, member.cookie);
    expect((await detail(task.id, member.cookie)).approvalReversedAt).toBeNull();
    await post(submission, member.cookie);
    expect((await detail(task.id, member.cookie)).approvalReversedAt).toBeNull();
  });

  test("もう一度承認されたら消える", async () => {
    const { admin, member, task, row, entryId } = await approved();
    await post(`/api/admin/point-entries/${entryId}/reverse`, admin.cookie);
    await post(`/api/admin/progress/${row.id}/approve`, admin.cookie);
    expect((await detail(task.id, member.cookie)).approvalReversedAt).toBeNull();
  });
});
