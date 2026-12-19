import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import type { ProgressRow } from "../src/db/schema";
import {
  insertGrant,
  insertNotification,
  insertProgress,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
  sendJson,
} from "./helpers";
import { insertTask } from "./points-helpers";

// 既存の処理への通知（#61）の組み込み。承認・非承認・取り消し・タスクの作成で、
// 元の書き込みが成功したときだけ、同じ batch の中で通知が 1 行入ることを確かめる

const post = (path: string, cookie: string) =>
  request(path, { method: "POST", headers: { Cookie: cookie } });

type NotificationDbRow = {
  kind: string;
  recipient_id: string | null;
  task_id: string | null;
  title: string;
  body: string | null;
  points: number | null;
  created_by: string | null;
};

/** そのタスクの通知（古い順） */
async function notificationsOfTask(taskId: string): Promise<NotificationDbRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT kind, recipient_id, task_id, title, body, points, created_by FROM notifications WHERE task_id = ? ORDER BY seq",
  )
    .bind(taskId)
    .all<NotificationDbRow>();
  return results;
}

/** 運営・メンバー・タスク（配点 30）・メンバーの進捗を用意する */
async function setUp(status: ProgressRow["status"] = "submitted") {
  const admin = await loginAsAdmin();
  const member = await loginAsMember();
  const task = await insertTask("部室の掃除");
  await env.DB.prepare("UPDATE tasks SET reward_points = 30 WHERE id = ?").bind(task.id).run();
  const progressRow = await insertProgress(task.id, member.user.id, status);
  return { admin, member, task, progressRow };
}

describe("承認", () => {
  test("成功すると、本人あての approved が 1 件入る（台帳と同じタスク名と点数）", async () => {
    const { admin, member, task, progressRow } = await setUp();
    const res = await post(`/api/admin/progress/${progressRow.id}/approve`, admin.cookie);
    expect(res.status).toBe(200);
    expect(await notificationsOfTask(task.id)).toEqual([
      {
        kind: "approved",
        recipient_id: member.user.id,
        task_id: task.id,
        title: "部室の掃除",
        body: null,
        points: 30,
        created_by: admin.user.id,
      },
    ]);
  });

  test("2 回送っても 1 件（2 回目は 409）", async () => {
    const { admin, task, progressRow } = await setUp();
    const statuses = [];
    for (let i = 0; i < 2; i++) {
      statuses.push(
        (await post(`/api/admin/progress/${progressRow.id}/approve`, admin.cookie)).status,
      );
    }
    expect(statuses).toEqual([200, 409]);
    expect(await notificationsOfTask(task.id)).toHaveLength(1);
  });

  test("同時に送っても 1 件", async () => {
    const { admin, task, progressRow } = await setUp();
    const other = await loginAsAdmin();
    const statuses = (
      await Promise.all([
        post(`/api/admin/progress/${progressRow.id}/approve`, admin.cookie),
        post(`/api/admin/progress/${progressRow.id}/approve`, other.cookie),
      ])
    )
      .map((res) => res.status)
      .sort();
    expect(statuses).toEqual([200, 409]);
    expect(await notificationsOfTask(task.id)).toHaveLength(1);
  });

  test("参加中（409）・自分の分（403）・ない ID（404）では作らない", async () => {
    const inProgress = await setUp("in_progress");
    expect(
      (
        await post(
          `/api/admin/progress/${inProgress.progressRow.id}/approve`,
          inProgress.admin.cookie,
        )
      ).status,
    ).toBe(409);
    expect(await notificationsOfTask(inProgress.task.id)).toEqual([]);

    const admin = await loginAsAdmin();
    const task = await insertTask("自分の分");
    const own = await insertProgress(task.id, admin.user.id, "submitted");
    expect((await post(`/api/admin/progress/${own.id}/approve`, admin.cookie)).status).toBe(403);
    expect(await notificationsOfTask(task.id)).toEqual([]);

    const before = await env.DB.prepare("SELECT count(*) AS n FROM notifications").first<{
      n: number;
    }>();
    expect(
      (await post("/api/admin/progress/00000000-0000-4000-8000-000000000000/approve", admin.cookie))
        .status,
    ).toBe(404);
    const after = await env.DB.prepare("SELECT count(*) AS n FROM notifications").first<{
      n: number;
    }>();
    expect(after?.n).toBe(before?.n);
  });

  test("同じ人・同じタスクに有効な付与がある（409 already_granted）なら作らない", async () => {
    const { admin, member, task, progressRow } = await setUp();
    // 外れて参加し直した場合と同じ形。前の参加に、取り消されていない付与が残っている
    const earlier = await insertProgress(task.id, member.user.id, "released");
    await insertGrant(earlier);
    const res = await post(`/api/admin/progress/${progressRow.id}/approve`, admin.cookie);
    expect(res.status).toBe(409);
    expect(await notificationsOfTask(task.id)).toEqual([]);
  });
});

describe("非承認・参加から外す", () => {
  test("承認待ちからなら rejected、参加中からなら removed が 1 件入る", async () => {
    for (const [status, kind] of [
      ["submitted", "rejected"],
      ["in_progress", "removed"],
    ] as const) {
      const { admin, member, task, progressRow } = await setUp(status);
      const res = await post(`/api/admin/progress/${progressRow.id}/reject`, admin.cookie);
      expect(res.status).toBe(200);
      expect(await notificationsOfTask(task.id)).toEqual([
        {
          kind,
          recipient_id: member.user.id,
          task_id: task.id,
          title: "部室の掃除",
          body: null,
          points: null,
          created_by: admin.user.id,
        },
      ]);
    }
  });

  test("タイトルは、その時点のタスク名", async () => {
    const { admin, task, progressRow } = await setUp();
    await env.DB.prepare("UPDATE tasks SET title = '名前を変えた' WHERE id = ?")
      .bind(task.id)
      .run();
    await post(`/api/admin/progress/${progressRow.id}/reject`, admin.cookie);
    expect((await notificationsOfTask(task.id))[0]?.title).toBe("名前を変えた");
  });

  test("2 回送っても 1 件（2 回目は 409）", async () => {
    const { admin, task, progressRow } = await setUp();
    const statuses = [];
    for (let i = 0; i < 2; i++) {
      statuses.push(
        (await post(`/api/admin/progress/${progressRow.id}/reject`, admin.cookie)).status,
      );
    }
    expect(statuses).toEqual([200, 409]);
    expect(await notificationsOfTask(task.id)).toHaveLength(1);
  });

  test("ない ID（404）では作らない", async () => {
    const admin = await loginAsAdmin();
    const count = () =>
      env.DB.prepare("SELECT count(*) AS n FROM notifications").first<{ n: number }>();
    const before = await count();
    const res = await post(
      "/api/admin/progress/00000000-0000-4000-8000-000000000000/reject",
      admin.cookie,
    );
    expect(res.status).toBe(404);
    expect(await count()).toEqual(before);
  });

  test("同時に送っても 1 件", async () => {
    const { admin, task, progressRow } = await setUp();
    const other = await loginAsAdmin();
    const statuses = (
      await Promise.all([
        post(`/api/admin/progress/${progressRow.id}/reject`, admin.cookie),
        post(`/api/admin/progress/${progressRow.id}/reject`, other.cookie),
      ])
    )
      .map((res) => res.status)
      .sort();
    expect(statuses).toEqual([200, 409]);
    expect(await notificationsOfTask(task.id)).toHaveLength(1);
  });

  test("完了（409）・自分の分（403）では作らない", async () => {
    const completed = await setUp("completed");
    expect(
      (await post(`/api/admin/progress/${completed.progressRow.id}/reject`, completed.admin.cookie))
        .status,
    ).toBe(409);
    expect(await notificationsOfTask(completed.task.id)).toEqual([]);

    const admin = await loginAsAdmin();
    const task = await insertTask("自分の分");
    const own = await insertProgress(task.id, admin.user.id, "submitted");
    expect((await post(`/api/admin/progress/${own.id}/reject`, admin.cookie)).status).toBe(403);
    expect(await notificationsOfTask(task.id)).toEqual([]);
  });
});

describe("承認の取り消し", () => {
  async function approved() {
    const context = await setUp();
    const res = await post(
      `/api/admin/progress/${context.progressRow.id}/approve`,
      context.admin.cookie,
    );
    const { entry } = (await res.json()) as { entry: { id: string } };
    return { ...context, entryId: entry.id };
  }

  test("成功すると、本人あての reversed が 1 件入る（点数は台帳と同じマイナス）", async () => {
    const { admin, member, task, entryId } = await approved();
    const res = await post(`/api/admin/point-entries/${entryId}/reverse`, admin.cookie);
    expect(res.status).toBe(200);
    const rows = await notificationsOfTask(task.id);
    expect(rows.map((row) => row.kind)).toEqual(["approved", "reversed"]);
    expect(rows[1]).toEqual({
      kind: "reversed",
      recipient_id: member.user.id,
      task_id: task.id,
      title: "部室の掃除",
      body: null,
      points: -30,
      created_by: admin.user.id,
    });
  });

  test("2 回送っても 1 件（2 回目は 409）", async () => {
    const { admin, task, entryId } = await approved();
    const statuses = [];
    for (let i = 0; i < 2; i++) {
      statuses.push(
        (await post(`/api/admin/point-entries/${entryId}/reverse`, admin.cookie)).status,
      );
    }
    expect(statuses).toEqual([200, 409]);
    expect(
      (await notificationsOfTask(task.id)).filter((row) => row.kind === "reversed"),
    ).toHaveLength(1);
  });

  test("同時に送っても 1 件", async () => {
    const { admin, task, entryId } = await approved();
    const other = await loginAsAdmin();
    const statuses = (
      await Promise.all([
        post(`/api/admin/point-entries/${entryId}/reverse`, admin.cookie),
        post(`/api/admin/point-entries/${entryId}/reverse`, other.cookie),
      ])
    )
      .map((res) => res.status)
      .sort();
    expect(statuses).toEqual([200, 409]);
    expect(
      (await notificationsOfTask(task.id)).filter((row) => row.kind === "reversed"),
    ).toHaveLength(1);
  });

  test("自分の分（403）・ない ID（404）では作らない", async () => {
    const admin = await loginAsAdmin();
    const task = await insertTask("自分の分");
    const own = await insertProgress(task.id, admin.user.id, "completed");
    const grant = await insertGrant(own);
    expect((await post(`/api/admin/point-entries/${grant.id}/reverse`, admin.cookie)).status).toBe(
      403,
    );
    expect(
      (
        await post(
          "/api/admin/point-entries/00000000-0000-4000-8000-000000000000/reverse",
          admin.cookie,
        )
      ).status,
    ).toBe(404);
    expect(await notificationsOfTask(task.id)).toEqual([]);
  });
});

describe("タスクの作成", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const input = (status: "open" | "closed") => ({
    title: `公開 ${crypto.randomUUID().slice(0, 8)}`,
    description: "説明",
    rewardPoints: 25,
    status,
    capacity: 3,
    closesAt: new Date(Date.now() + 7 * DAY).toISOString(),
    type: "contribution",
  });

  test("open で作ると、全員向けの task_published が 1 件入り、作成者には既読の行が入る", async () => {
    const admin = await loginAsAdmin();
    const body = input("open");
    const res = await sendJson("POST", "/api/admin/tasks", body, admin.cookie);
    expect(res.status).toBe(201);
    const task = (await res.json()) as { id: string };
    expect(await notificationsOfTask(task.id)).toEqual([
      {
        kind: "task_published",
        recipient_id: null,
        task_id: task.id,
        title: body.title,
        body: null,
        points: 25,
        created_by: admin.user.id,
      },
    ]);
    const reads = await env.DB.prepare(
      "SELECT r.user_id FROM notification_reads r JOIN notifications n ON n.id = r.notification_id WHERE n.task_id = ?",
    )
      .bind(task.id)
      .all();
    expect(reads.results).toEqual([{ user_id: admin.user.id }]);
  });

  test("closed で作ったときと、あとから open に変えたときは作らない", async () => {
    const admin = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/tasks", input("closed"), admin.cookie);
    expect(res.status).toBe(201);
    const task = (await res.json()) as { id: string };
    expect(await notificationsOfTask(task.id)).toEqual([]);
    const patch = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { status: "open" },
      admin.cookie,
    );
    expect(patch.status).toBe(200);
    expect(await notificationsOfTask(task.id)).toEqual([]);
  });

  test("入力の誤り（400）では作らない", async () => {
    const admin = await loginAsAdmin();
    const body = { ...input("open"), rewardPoints: 0 };
    const res = await sendJson("POST", "/api/admin/tasks", body, admin.cookie);
    expect(res.status).toBe(400);
    const row = await env.DB.prepare("SELECT 1 FROM notifications WHERE title = ?")
      .bind(body.title)
      .first();
    expect(row).toBeNull();
  });
});

describe("通知を作らない操作と、消えるとき", () => {
  test("メンバーの無効化で外れた参加では、通知を作らない", async () => {
    const { admin, member, task } = await setUp("in_progress");
    const res = await post(`/api/admin/members/${member.user.id}/disable`, admin.cookie);
    expect(res.status).toBe(200);
    const progress = await env.DB.prepare("SELECT status FROM progress WHERE task_id = ?")
      .bind(task.id)
      .first<{ status: string }>();
    expect(progress?.status).toBe("released");
    expect(await notificationsOfTask(task.id)).toEqual([]);
    const forMember = await env.DB.prepare(
      "SELECT count(*) AS n FROM notifications WHERE recipient_id = ?",
    )
      .bind(member.user.id)
      .first<{ n: number }>();
    expect(forMember?.n).toBe(0);
  });

  test("本人による辞退では、通知を作らない", async () => {
    const { member, task } = await setUp("in_progress");
    const res = await send("DELETE", `/api/tasks/${task.id}/participation`, member.cookie);
    expect(res.status).toBe(200);
    expect(await notificationsOfTask(task.id)).toEqual([]);
  });

  test("タスクを削除すると、そのタスクの通知（task_published・rejected）と既読の行も消える", async () => {
    const { admin, member, task, progressRow } = await setUp();
    const published = await insertNotification({
      kind: "task_published",
      taskId: task.id,
      title: task.title,
    });
    expect((await post(`/api/admin/progress/${progressRow.id}/reject`, admin.cookie)).status).toBe(
      200,
    );
    await post(`/api/notifications/${published.id}/read`, member.cookie);
    expect(await notificationsOfTask(task.id)).toHaveLength(2);

    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie);
    expect(res.status).toBe(204);
    expect(await notificationsOfTask(task.id)).toEqual([]);
    const reads = await env.DB.prepare(
      "SELECT count(*) AS n FROM notification_reads WHERE notification_id = ?",
    )
      .bind(published.id)
      .first<{ n: number }>();
    expect(reads?.n).toBe(0);
  });
});
