import { createTaskSchema, updateTaskSchema } from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { tasks } from "../db/schema";
import type { AppEnv } from "../env";

export const adminTaskRoutes = new Hono<AppEnv>()

// 【タスクの作成】
  .post("/", async (c) => {
    const user = c.var.user;
    if (!user) {
      return c.json({ ok: false, error: "unauthorized" }, 401);
    }

    // ① 送られてきたJSONを読み取る
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: "invalid_json" }, 400);
    }

    // ② 作成したZodスキーマで入力をチェックする
    const result = createTaskSchema.safeParse(body);

    if (!result.success) {
      return c.json({
        ok: false,
        error: "invalid_input",
        issues: result.error.issues,
      }, 400);
    }

    // ③ サーバー側で設定する情報を追加する
    const now = new Date().toISOString();

    const task = {
      ...result.data,
      id: crypto.randomUUID(),
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };

    // ④ DBに保存する
    const db = drizzle(c.env.DB);

    try {
      await db.insert(tasks).values(task);
    } catch (error) {
      console.error("タスクの作成に失敗しました", error);
      return c.json({
        ok: false,
        error: "internal_server_error",
      }, 500);
    }

    // ⑤ 作成したタスクを返す
    return c.json(task, 201);
  })

   // 【タスクの編集】
  .patch("/:taskId", async (c) => {
    // ① URLから編集対象のIDを取得する
    const taskId = c.req.param("taskId");

    // ② JSONを読み取る
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: "invalid_json" }, 400);
    }

    // ③ 編集用スキーマで入力をチェックする
    const result = updateTaskSchema.safeParse(body);

    if (!result.success) {
      return c.json({
        ok: false,
        error: "invalid_input",
        issues: result.error.issues,
      }, 400);
    }

    const db = drizzle(c.env.DB);

    try {
      // ④ 指定したタスクだけを更新する
      const [updatedTask] = await db
        .update(tasks)
        .set({
          ...result.data,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(tasks.id, taskId))
        .returning();

      // 更新対象がなかった場合
      if (!updatedTask) {
        return c.json({ ok: false, error: "not_found" }, 404);
      }

      // ⑤ 更新後のタスクを返す
      return c.json(updatedTask, 200);
    } catch (error) {
      console.error("タスクの編集に失敗しました", error);
      return c.json({
        ok: false,
        error: "internal_server_error",
      }, 500);
    }
  })

  // 【タスクの削除】
  .delete("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    try {
      // 指定したタスクだけを削除する
      const [deletedTask] = await db
        .delete(tasks)
        .where(eq(tasks.id, taskId))
        .returning({ id: tasks.id });

      // 削除対象がなかった場合
      if (!deletedTask) {
        return c.json({ ok: false, error: "not_found" }, 404);
      }

      // 204では本文を返さない
      return c.body(null, 204);
    } catch (error) {
      console.error("タスクの削除に失敗しました", error);
      return c.json({
        ok: false,
        error: "internal_server_error",
      }, 500);
    }
  });