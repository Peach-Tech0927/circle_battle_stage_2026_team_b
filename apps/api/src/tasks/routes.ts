import { taskListSchema, taskSchema } from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { tasks } from "../db/schema";
import type { AppEnv } from "../env";
import { join, type ParticipationError, transition } from "./participation";

/** 操作に失敗したときの応答。タスクがなければ 404、状態が合わなければ 409 */
function participationError(c: Context<AppEnv>, result: ParticipationError) {
  const { error, ...detail } = result;
  if (error === "not_found") return c.json({ ok: false as const, error }, 404);
  return c.json({ ok: false as const, error, ...detail }, 409);
}

/** requireUser を通ったあとのログイン中の人。型の上では null がありうるので、ここで確かめる */
function userIdOf(c: Context<AppEnv>): string {
  const user = c.var.user;
  if (!user) throw new Error("requireUser を通っていません");
  return user.id;
}

export const taskRoutes = new Hono<AppEnv>()
  // 一覧・詳細・参加の操作のすべてで、ログインを必須にする
  .use(requireUser)

  // タスク一覧
  .get("/", async (c) => {
    const db = drizzle(c.env.DB);
    const rows = await db.select().from(tasks);

    const response = taskListSchema.parse(rows);
    return c.json(response, 200);
  })

  // タスク詳細
  .get("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    const [task] = await db.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);

    if (!task) {
      return c.json({ ok: false, error: "not_found" }, 404);
    }

    const response = taskSchema.parse(task);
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
    const result = await transition(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      ["in_progress"],
      { status: "submitted", releasedReason: null },
      new Date().toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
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
