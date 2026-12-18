import type { MyProgress, Task } from "@app/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { insertProgress, loginAsAdmin, loginAsMember, send, sendJson } from "./helpers";
import { progress, tasks, users } from "../src/db/schema";
import { join as joinInDb, transition as transitionInDb } from "../src/tasks/participation";

// メンバー本人の参加・判定依頼・取り下げ・辞退（/api/tasks/:taskId/participation）。
// 状態遷移は #28 の「3. 完了までの流れ」のとおり:
//   参加 → in_progress、判定依頼 in_progress → submitted、取り下げ submitted → in_progress、
//   辞退 in_progress・submitted → released（member）

const contributionInput = {
  title: "イベントの紹介文",
  description: "次のイベントの紹介文を書く",
  rewardPoints: 30,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "contribution",
};

/**
 * 運営としてタスクを 1 件作る。上書きしたい項目だけ渡す。
 * 作成 API は過去の締め切りを断るので、締め切りを過ぎたタスクは作ったあとに DB で締め切りを書き換える
 */
async function createTask(
  overrides: Record<string, unknown> = {},
  { pastClosesAt = false }: { pastClosesAt?: boolean } = {},
) {
  const { cookie } = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...contributionInput, ...overrides },
    cookie,
  );
  expect(res.status).toBe(201);
  const task = (await res.json()) as Task;
  if (!pastClosesAt) return task;
  const closesAt = "2000-01-01T00:00:00.000Z";
  await drizzle(env.DB).update(tasks).set({ closesAt }).where(eq(tasks.id, task.id));
  return { ...task, closesAt };
}

const join = (taskId: string, cookie?: string) =>
  sendJson("POST", `/api/tasks/${taskId}/participation`, {}, cookie);
const withdraw = (taskId: string, cookie?: string) =>
  send("DELETE", `/api/tasks/${taskId}/participation`, cookie);
const submit = (taskId: string, cookie?: string) =>
  sendJson("POST", `/api/tasks/${taskId}/participation/submission`, {}, cookie);
const unsubmit = (taskId: string, cookie?: string) =>
  send("DELETE", `/api/tasks/${taskId}/participation/submission`, cookie);

/** その人のそのタスクの進捗を、古い順にすべて読む（外れた行も含む） */
async function progressRows(taskId: string, userId: string) {
  return drizzle(env.DB)
    .select()
    .from(progress)
    .where(and(eq(progress.taskId, taskId), eq(progress.userId, userId)))
    .orderBy(progress.createdAt);
}

/** 進捗の状態を DB で直接変える。運営の承認・非承認の API ができるまでの下ごしらえ用 */
async function setStatus(progressId: string, status: "completed" | "released") {
  await drizzle(env.DB)
    .update(progress)
    .set({ status, releasedReason: status === "released" ? "admin" : null })
    .where(eq(progress.id, progressId));
}

const missingId = "00000000-0000-4000-8000-000000000000";

describe("ログインと、タスクがないとき", () => {
  test("未ログインは、どの操作も 401", async () => {
    const task = await createTask();
    for (const res of [
      await join(task.id),
      await submit(task.id),
      await unsubmit(task.id),
      await withdraw(task.id),
    ]) {
      expect(res.status).toBe(401);
    }
  });

  test("存在しないタスクは、どの操作も 404", async () => {
    const { cookie } = await loginAsMember();
    for (const res of [
      await join(missingId, cookie),
      await submit(missingId, cookie),
      await unsubmit(missingId, cookie),
      await withdraw(missingId, cookie),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
  });
});

describe("POST /api/tasks/:taskId/participation（参加する）", () => {
  test("募集中なら 201 と in_progress の進捗が返り、DB にも 1 行入る", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    const res = await join(task.id, cookie);
    expect(res.status).toBe(201);
    const body = (await res.json()) as MyProgress;
    expect(body).toMatchObject({ taskId: task.id, status: "in_progress", releasedReason: null });
    expect(body.createdAt).toBe(body.updatedAt);

    const rows = await progressRows(task.id, user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: body.id, status: "in_progress" });
  });

  test("成長タスクにも参加できる", async () => {
    const task = await createTask({ type: "growth" });
    const { cookie } = await loginAsMember();
    expect((await join(task.id, cookie)).status).toBe(201);
  });

  test("運営も参加できる", async () => {
    const task = await createTask();
    const { cookie } = await loginAsAdmin();
    expect((await join(task.id, cookie)).status).toBe(201);
  });

  test("参加中・承認待ちのあいだにもう一度押すと 409 already_participating", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);

    const again = await join(task.id, cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({
      ok: false,
      error: "already_participating",
      status: "in_progress",
    });

    await submit(task.id, cookie);
    expect(await (await join(task.id, cookie)).json()).toMatchObject({
      error: "already_participating",
      status: "submitted",
    });
  });

  test("完了したタスクにもう一度押すと 409 already_completed", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    await insertProgress(task.id, user.id, "completed");
    const res = await join(task.id, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "already_completed" });
  });

  test("運営が募集を終了したタスクは 409 not_recruiting（manual）", async () => {
    const task = await createTask({ status: "closed" });
    const { cookie } = await loginAsMember();
    const res = await join(task.id, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "not_recruiting",
      closedReasons: ["manual"],
    });
  });

  test("締め切りを過ぎたタスクは 409 not_recruiting（deadline_passed）", async () => {
    const task = await createTask({}, { pastClosesAt: true });
    const { cookie } = await loginAsMember();
    const res = await join(task.id, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ closedReasons: ["deadline_passed"] });
  });

  test("定員は参加中・承認待ち・完了で数え、外れた人は数えない", async () => {
    const task = await createTask({ capacity: 3 });
    const a = await loginAsMember();
    const b = await loginAsMember();
    const c = await loginAsMember();
    const released = await loginAsMember();
    await insertProgress(task.id, a.user.id, "in_progress");
    await insertProgress(task.id, b.user.id, "submitted");
    await insertProgress(task.id, released.user.id, "released");

    // 参加中 1 + 承認待ち 1 = 2 人なので、あと 1 人入れる
    expect((await join(task.id, c.cookie)).status).toBe(201);

    // 3 人そろったので、次の人は入れない
    const late = await loginAsMember();
    const res = await join(task.id, late.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ closedReasons: ["capacity_reached"] });
  });

  test("当てはまる理由はすべて返す", async () => {
    const task = await createTask({ status: "closed", capacity: 1 }, { pastClosesAt: true });
    const other = await loginAsMember();
    await insertProgress(task.id, other.user.id, "completed");
    const { cookie } = await loginAsMember();
    expect(await (await join(task.id, cookie)).json()).toMatchObject({
      closedReasons: ["manual", "deadline_passed", "capacity_reached"],
    });
  });

  test("満員のタスクに参加済みの人が押したときは、満員より参加済みを伝える", async () => {
    const task = await createTask({ capacity: 1 });
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    expect(await (await join(task.id, cookie)).json()).toMatchObject({
      error: "already_participating",
    });
  });

  test("辞退したあとは参加し直せ、新しい行ができる（古い行は履歴として残る）", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    const first = (await (await join(task.id, cookie)).json()) as MyProgress;
    await withdraw(task.id, cookie);

    const res = await join(task.id, cookie);
    expect(res.status).toBe(201);
    const second = (await res.json()) as MyProgress;
    expect(second.id).not.toBe(first.id);

    const rows = await progressRows(task.id, user.id);
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [first.id, "released"],
      [second.id, "in_progress"],
    ]);
  });

  test("運営に非承認にされたあとも、募集中なら参加し直せる", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    const first = (await (await join(task.id, cookie)).json()) as MyProgress;
    await setStatus(first.id, "released");
    expect((await join(task.id, cookie)).status).toBe(201);
  });

  test("最後の 1 枠に 2 人が同時に押しても、入れるのは 1 人だけ", async () => {
    const task = await createTask({ capacity: 1 });
    const a = await loginAsMember();
    const b = await loginAsMember();
    const statuses = (await Promise.all([join(task.id, a.cookie), join(task.id, b.cookie)]))
      .map((r) => r.status)
      .sort();
    expect(statuses).toEqual([201, 409]);

    const [{ value }] = await env.DB.prepare(
      "SELECT count(*) AS value FROM progress WHERE task_id = ?",
    )
      .bind(task.id)
      .all<{ value: number }>()
      .then((r) => r.results as [{ value: number }]);
    expect(value).toBe(1);
  });

  test("同じ人が同時に 2 回押しても、進捗は 1 行だけ", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    const statuses = (await Promise.all([join(task.id, cookie), join(task.id, cookie)]))
      .map((r) => r.status)
      .sort();
    expect(statuses).toEqual([201, 409]);
    expect(await progressRows(task.id, user.id)).toHaveLength(1);
  });

  test("参加してもポイントの台帳には何も入らない", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    await join(task.id, cookie);
    const { results } = await env.DB.prepare("SELECT * FROM point_entries WHERE user_id = ?")
      .bind(user.id)
      .all();
    expect(results).toEqual([]);
  });
});

describe("POST /api/tasks/:taskId/participation/submission（判定をお願いする）", () => {
  test("参加中なら 200 と submitted の進捗が返る", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    const joined = (await (await join(task.id, cookie)).json()) as MyProgress;

    const res = await submit(task.id, cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as MyProgress;
    expect(body).toMatchObject({ id: joined.id, status: "submitted", releasedReason: null });
    expect(body.createdAt).toBe(joined.createdAt);
  });

  test("承認待ちのあいだにもう一度押すと 409 invalid_transition", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    await submit(task.id, cookie);
    const res = await submit(task.id, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      ok: false,
      error: "invalid_transition",
      status: "submitted",
    });
  });

  test("完了したあとは 409 invalid_transition", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    await insertProgress(task.id, user.id, "completed");
    expect(await (await submit(task.id, cookie)).json()).toMatchObject({
      error: "invalid_transition",
      status: "completed",
    });
  });

  test("参加していなければ 409 not_participating（外れたあとも同じ）", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    const res = await submit(task.id, cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "not_participating" });

    await join(task.id, cookie);
    await withdraw(task.id, cookie);
    expect(await (await submit(task.id, cookie)).json()).toMatchObject({
      error: "not_participating",
    });
  });

  test("ほかの人の進捗は変わらない", async () => {
    const task = await createTask();
    const a = await loginAsMember();
    const b = await loginAsMember();
    await join(task.id, a.cookie);
    expect((await submit(task.id, b.cookie)).status).toBe(409);
    const [row] = await progressRows(task.id, a.user.id);
    expect(row?.status).toBe("in_progress");
  });
});

describe("DELETE /api/tasks/:taskId/participation/submission（判定の依頼を取り下げる）", () => {
  test("承認待ちなら 200 と in_progress の進捗が返る", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    await submit(task.id, cookie);
    const res = await unsubmit(task.id, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "in_progress", releasedReason: null });
  });

  test("参加中のときは 409 invalid_transition", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    expect(await (await unsubmit(task.id, cookie)).json()).toMatchObject({
      error: "invalid_transition",
      status: "in_progress",
    });
  });

  test("完了したあとは 409 invalid_transition（承認の取り消しは運営の操作）", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    await insertProgress(task.id, user.id, "completed");
    expect((await unsubmit(task.id, cookie)).status).toBe(409);
  });
});

describe("DELETE /api/tasks/:taskId/participation（辞退する）", () => {
  test("参加中なら 200 と、理由 member で外れた進捗が返る", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    const res = await withdraw(task.id, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "released", releasedReason: "member" });
  });

  test("承認待ちからも辞退できる", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    await submit(task.id, cookie);
    expect(await (await withdraw(task.id, cookie)).json()).toMatchObject({
      status: "released",
    });
  });

  test("完了したあとは 409 invalid_transition", async () => {
    const task = await createTask();
    const { user, cookie } = await loginAsMember();
    await insertProgress(task.id, user.id, "completed");
    expect(await (await withdraw(task.id, cookie)).json()).toMatchObject({
      error: "invalid_transition",
      status: "completed",
    });
  });

  test("参加していなければ 409 not_participating", async () => {
    const task = await createTask();
    const { cookie } = await loginAsMember();
    expect(await (await withdraw(task.id, cookie)).json()).toEqual({
      ok: false,
      error: "not_participating",
    });
  });

  test("辞退すると枠が空き、満員だったタスクに別の人が参加できる", async () => {
    const task = await createTask({ capacity: 1 });
    const a = await loginAsMember();
    const b = await loginAsMember();
    await join(task.id, a.cookie);
    expect((await join(task.id, b.cookie)).status).toBe(409);
    await withdraw(task.id, a.cookie);
    expect((await join(task.id, b.cookie)).status).toBe(201);
  });
});

describe("募集が終わったあと", () => {
  test("参加済みの人の判定依頼・取り下げ・辞退は続けられる", async () => {
    const task = await createTask({ capacity: 1 });
    const { cookie } = await loginAsMember();
    await join(task.id, cookie);
    // 手動で終了し、締め切りも過ぎた状態にする（満員でもある）
    await drizzle(env.DB)
      .update(tasks)
      .set({ status: "closed", closesAt: "2000-01-01T00:00:00.000Z" })
      .where(eq(tasks.id, task.id));

    expect((await submit(task.id, cookie)).status).toBe(200);
    expect((await unsubmit(task.id, cookie)).status).toBe(200);
    expect((await withdraw(task.id, cookie)).status).toBe(200);
    // 外れたあとの参加し直しは、新しい参加なので止まる
    expect(await (await join(task.id, cookie)).json()).toMatchObject({
      error: "not_recruiting",
    });
  });
});

describe("リクエストの途中で無効にされた人", () => {
  // loadUser を通ったあとに運営が無効にした状況を作るため、API ではなく participation.ts の関数を直接呼ぶ。
  // 関数を呼ぶ前に DB の disabled_at を直接書き換える（loadUser はもう通ったものとする）
  const disableInDb = (userId: string) =>
    drizzle(env.DB)
      .update(users)
      .set({ disabledAt: new Date().toISOString() })
      .where(eq(users.id, userId));

  test("参加も、判定の依頼・取り下げ・辞退も書き込まず、unauthorized を返す", async () => {
    const task = await createTask();
    const member = await loginAsMember();
    const now = () => new Date().toISOString();
    // 参加中の進捗を 1 つ持たせておく（判定の依頼・辞退を試すため）
    const other = await createTask();
    const current = await insertProgress(other.id, member.user.id, "in_progress");
    await disableInDb(member.user.id);

    expect(await joinInDb(env.DB, task.id, member.user.id, now())).toEqual({
      error: "unauthorized",
    });
    expect(
      await transitionInDb(
        env.DB,
        other.id,
        member.user.id,
        ["in_progress"],
        { status: "submitted", releasedReason: null },
        now(),
      ),
    ).toEqual({ error: "unauthorized" });
    expect(
      await transitionInDb(
        env.DB,
        other.id,
        member.user.id,
        ["in_progress", "submitted"],
        { status: "released", releasedReason: "member" },
        now(),
      ),
    ).toEqual({ error: "unauthorized" });

    // 何も書き込まれていない
    const rows = await drizzle(env.DB)
      .select()
      .from(progress)
      .where(eq(progress.userId, member.user.id));
    expect(rows).toEqual([current]);
  });

  test("有効な人なら、同じ関数で書き込める（条件が有効な人を止めていない）", async () => {
    const task = await createTask();
    const member = await loginAsMember();
    const result = await joinInDb(env.DB, task.id, member.user.id, new Date().toISOString());
    expect(result).toMatchObject({ ok: true, progress: { status: "in_progress" } });
  });
});
