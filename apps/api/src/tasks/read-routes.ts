import {
  taskListResponseSchema,
  taskResponseSchema,
} from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { tasks } from "../db/schema";
import type { AppEnv } from "../env";

export const taskRoutes = new Hono<AppEnv>()
  // 一覧・詳細の両方でログインを必須にする
  .use(requireUser)

  // タスク一覧
  .get("/", async (c) => {
    const db = drizzle(c.env.DB);
    const rows = await db.select().from(tasks);

    const response = taskListResponseSchema.parse(rows);
    return c.json(response, 200);
  })

  // タスク詳細
  .get("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    const [task] = await db
      .select()
      .from(tasks)
      .where(eq(tasks.id, taskId))
      .limit(1);

    if (!task) {
      return c.json(
        { ok: false, error: "not_found" },
        404,
      );
    }

    const response = taskResponseSchema.parse(task);
    return c.json(response, 200);
  });