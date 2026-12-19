import { memberTaskDetailSchema, memberTaskListSchema, type MyProgress } from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { tasks } from "../db/schema";
import type { AppEnv } from "../env";
import { limitList } from "../list-limit";
import { displayName, notifyAdminReviewRequested, runAfterResponse } from "../discord/notify";
import {
  adminReleaseSince,
  selectAdminRelease,
  selectAdminReturn,
  selectApprovalReversed,
} from "./admin-release";
import { memberTasksQuery, selectMemberTasks, toMemberTasks } from "./member-tasks";
import { join, type ParticipationError, transition } from "./participation";
import { claimReviewNotification } from "./review-notify";

/**
 * 操作に失敗したときの応答。タスクがなければ 404、状態が合わなければ 409。
 * リクエストの途中で本人が無効にされていたら、ログインしていないのと同じ 401（requireUser と同じ形）
 */
function participationError(c: Context<AppEnv>, result: ParticipationError) {
  const { error, ...detail } = result;
  if (error === "unauthorized") return c.json({ ok: false as const, error }, 401);
  if (error === "not_found") return c.json({ ok: false as const, error }, 404);
  return c.json({ ok: false as const, error, ...detail }, 409);
}

/** requireUser を通ったあとのログイン中の人。型の上では null がありうるので、ここで確かめる */
function userIdOf(c: Context<AppEnv>): string {
  const user = c.var.user;
  if (!user) throw new Error("requireUser を通っていません");
  return user.id;
}

/**
 * 判定依頼が通ったことを、運営向けの Discord チャンネルに送る（#28 の 7 節）。
 * 状態が実際に変わったときだけ呼ぶ。同じ人・同じタスクでは 10 分に 1 回まで（送る権利を取れたときだけ送る。review-notify.ts）。
 * 権利の取得とタスク名の読み取りも含めて応答を返したあとに行うので、
 * どれに失敗しても、判定依頼は成功のまま（失敗は runAfterResponse がログに残す）
 */
function notifyReviewRequested(c: Context<AppEnv>, progress: MyProgress, now: Date) {
  const user = c.var.user;
  // 送り先がなければ、タスク名も読まない
  if (!user || !c.env.DISCORD_ADMIN_WEBHOOK_URL) return;
  const origin = new URL(c.req.url).origin;
  runAfterResponse(
    c,
    (async () => {
      const claimed = await claimReviewNotification(
        c.env.DB,
        { progressId: progress.id, taskId: progress.taskId, userId: user.id },
        now,
      );
      if (!claimed) return;
      const [task] = await drizzle(c.env.DB)
        .select({ title: tasks.title })
        .from(tasks)
        .where(eq(tasks.id, progress.taskId))
        .limit(1);
      if (!task) return;
      await notifyAdminReviewRequested(c.env.DISCORD_ADMIN_WEBHOOK_URL, {
        name: displayName(user.name, user.githubUsername),
        taskTitle: task.title,
        origin,
      });
    })(),
  );
}

export const taskRoutes = new Hono<AppEnv>()
  // 一覧・詳細・参加の操作のすべてで、ログインを必須にする
  .use(requireUser)

  // タスク一覧。新しい順に上限（LIST_LIMIT）件まで
  .get("/", async (c) => {
    const rows = await selectMemberTasks(drizzle(c.env.DB), userIdOf(c), new Date().toISOString());

    const response = memberTaskListSchema.parse(limitList(rows));
    return c.json(response, 200);
  })

  // タスク詳細。運営に外された参加・差し戻し・承認の取り消しの知らせ（adminRelease・adminReturn・approvalReversedAt）は、
  // ログイン中の本人のこのタスクの分だけを読む（#65・#78）
  .get("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const userId = userIdOf(c);
    const now = new Date().toISOString();
    const db = drizzle(c.env.DB);
    // 同じ batch（1 つのトランザクション）で読み、あいだに非承認や参加し直しが入って、食い違った組を返さないようにする
    const [taskRows, [adminRelease], [adminReturn], [approvalReversed]] = await db.batch([
      memberTasksQuery(db, userId, taskId),
      selectAdminRelease(db, userId, taskId, adminReleaseSince(now)),
      selectAdminReturn(db, userId, taskId),
      selectApprovalReversed(db, userId, taskId),
    ]);
    const [task] = toMemberTasks(taskRows, now);

    if (!task) {
      return c.json({ ok: false, error: "not_found" }, 404);
    }

    const response = memberTaskDetailSchema.parse({
      ...task,
      adminRelease: adminRelease ?? null,
      adminReturn: adminReturn ?? null,
      approvalReversedAt: approvalReversed?.reversedAt ?? null,
    });
    return c.json(response, 200);
  })

  // 参加する（やります / 挑戦する）。201 と自分の進捗（in_progress）を返す
  .post("/:taskId/participation", async (c) => {
    const result = await join(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      new Date().toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
    return c.json(result.progress, 201);
  })

  // 辞退する。参加中・承認待ちから外れる。外れた行は履歴として残す
  .delete("/:taskId/participation", async (c) => {
    const result = await transition(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      ["in_progress", "submitted"],
      { status: "released", releasedReason: "member" },
      new Date().toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
    return c.json(result.progress, 200);
  })

  // 判定をお願いする。根拠は Discord で出すので、本文は受け取らない
  .post("/:taskId/participation/submission", async (c) => {
    const now = new Date();
    const result = await transition(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      ["in_progress"],
      { status: "submitted", releasedReason: null },
      now.toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
    notifyReviewRequested(c, result.progress, now);
    return c.json(result.progress, 200);
  })

  // 判定の依頼を取り下げる
  .delete("/:taskId/participation/submission", async (c) => {
    const result = await transition(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      ["submitted"],
      { status: "in_progress", releasedReason: null },
      new Date().toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
    return c.json(result.progress, 200);
  });
