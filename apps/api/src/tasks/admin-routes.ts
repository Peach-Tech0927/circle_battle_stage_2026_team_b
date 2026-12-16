import { createTaskSchema, updateTaskSchema } from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { tasks } from "../db/schema";
import type { AppEnv } from "../env";
import { validator } from "hono/validator";

/** 本文を検証し、RPC クライアントにも入力の型を伝える */
const taskJson = (schema: typeof createTaskSchema) =>
  validator("json", (value, c) => {
    const result = schema.safeParse(value);

    if (!result.success) {
      return c.json(
        {
          ok: false,
          error: "invalid_input",
          issues: result.error.issues,
        },
        400,
      );
    }
    return result.data;
  });

export const adminTaskRoutes = new Hono<AppEnv>()

  // タスクの作成
  .post("/", taskJson(createTaskSchema), async (c) => {
    const user = c.var.user;
    // requireAdmin を通っているので、ここに来る時点で必ずログイン済み。
    // 型の上では null がありうるので、下で user.id を使うために確かめている。
    if (!user) {
      return c.json({ ok: false, error: "unauthorized" }, 401);
    }
    const input = c.req.valid("json");
    const db = drizzle(c.env.DB);
    const now = new Date().toISOString();
    const task = {
      ...input,
      id: crypto.randomUUID(),
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };

    try {
      await db.insert(tasks).values(task);
    } catch (error) {
      console.error("タスクの作成に失敗しました", error);
      return c.json(
        {
          ok: false,
          error: "internal_server_error",
        },
        500,
      );
    }

    return c.json(task, 201);
  })

  // タスクの編集
  .patch("/:taskId", taskJson(updateTaskSchema), async (c) => {
    const input = c.req.valid("json");
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    try {
      const [updatedTask] = await db
        .update(tasks)
        .set({
          ...input,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(tasks.id, taskId))
        .returning();

      // 更新対象がなかった場合
      if (!updatedTask) {
        return c.json({ ok: false, error: "not_found" }, 404);
      }

      return c.json(updatedTask, 200);
    } catch (error) {
      console.error("タスクの編集に失敗しました", error);
      return c.json(
        {
          ok: false,
          error: "internal_server_error",
        },
        500,
      );
    }
  })

  // タスクの削除
  .delete("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    try {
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
      return c.json(
        {
          ok: false,
          error: "internal_server_error",
        },
        500,
      );
    }
  });
