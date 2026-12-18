import {
  closesAtPastIssues,
  createTaskSchema,
  growthLimitIssues,
  updateTaskSchema,
} from "@app/shared";
import { and, eq, notExists } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { validator } from "hono/validator";
import { pointEntries, progress, tasks } from "../db/schema";
import { jsonBodyLimit } from "../body-limit";
import type { AppEnv } from "../env";

/** 400 で返すエラー 1 件。zod の issue のうち、画面が項目ごとのエラーを出すのに使う部分 */
type InputIssue = { code: string; path: PropertyKey[]; message: string };

/** zod のスキーマのうち、ここで使う部分。api は zod に直接依存しないので、形だけで受け取る */
type Parser<T> = {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: InputIssue[] } };
};

/**
 * JSON として読む Content-Type か。hono の validator と同じ判定（application/json と application/◯◯+json。charset などの付加は無視）。
 * これに当たらない本文を、validator は読まずに {} として渡してくる
 */
function isJsonContentType(contentType: string | undefined): boolean {
  const mediaType = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return /^application\/([\w.-]+\+)?json$/.test(mediaType);
}

/**
 * 本文を検証し、RPC クライアントにも入力の型を伝える。
 * Content-Type が JSON でなければ 415 で断る（{} として検証すると、全項目が未入力のエラーになって原因が分かりにくいため）。
 * 本文のない POST・DELETE を落とさないよう、アプリ全体ではなく本文を受けるルートにだけ掛ける
 */
const taskJson = <T>(schema: Parser<T>) =>
  validator("json", (value, c) => {
    if (!isJsonContentType(c.req.header("Content-Type"))) {
      return c.json({ ok: false, error: "unsupported_media_type" }, 415);
    }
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

/**
 * 外部キー違反のエラーかどうか。D1 のエラーは drizzle に包まれて cause に入ることがあるので、cause もたどる
 */
export function isForeignKeyError(error: unknown): boolean {
  let current: unknown = error;
  // cause が循環していても止まるよう、たどる深さに上限を付ける
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current.message.includes("FOREIGN KEY constraint failed")) return true;
    current = current.cause;
  }
  return false;
}

export const adminTaskRoutes = new Hono<AppEnv>()

  // タスクの作成
  .post("/", jsonBodyLimit, taskJson(createTaskSchema), async (c) => {
    const user = c.var.user;
    // requireAdmin を通っているので、ここに来る時点で必ずログイン済み。
    // 型の上では null がありうるので、下で user.id を使うために確かめている。
    if (!user) {
      return c.json({ ok: false, error: "unauthorized" }, 401);
    }
    const input = c.req.valid("json");
    const db = drizzle(c.env.DB);
    const nowDate = new Date();
    // 作るタスクの締め切りは、いまより後だけ。いまの時刻で決まるのでスキーマではなくここで確かめる
    // （編集では、過去にして「その場で締め切る」ことを許す）
    const pastIssues = closesAtPastIssues(input, nowDate);
    if (pastIssues.length > 0) {
      return c.json({ ok: false, error: "invalid_input", issues: pastIssues }, 400);
    }
    const now = nowDate.toISOString();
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
  .patch("/:taskId", jsonBodyLimit, taskJson(updateTaskSchema), async (c) => {
    const input = c.req.valid("json");
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    try {
      // 成長タスクに定員・締め切りを入れられないかは、DB に保存された種類で決まる。
      // 種類はどの API からも変えられないので、先に読んでから更新しても、そのあいだに種類が変わることはない
      // （DB の CHECK に当たって 500 になる前に、どの項目が悪いかを 400 で返す）
      const [current] = await db
        .select({ type: tasks.type })
        .from(tasks)
        .where(eq(tasks.id, taskId))
        .limit(1);
      if (!current) {
        return c.json({ ok: false, error: "not_found" }, 404);
      }
      if (current.type === "growth") {
        const issues = growthLimitIssues(input);
        if (issues.length > 0) {
          return c.json({ ok: false, error: "invalid_input", issues }, 400);
        }
      }

      const [updatedTask] = await db
        .update(tasks)
        .set({
          ...input,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(tasks.id, taskId))
        .returning();

      // 読んだあとに削除された場合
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

  // タスクの削除。台帳に 1 行でも記録があれば消さない（取り消し済みで合計 0 点でも同じ）
  .delete("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    // 「このタスクの進捗に、台帳の行が 1 行もない」。事前の SELECT ではなく削除の条件に入れ、確認と削除のあいだに承認が入る隙をなくす
    const noPointEntries = notExists(
      db
        .select({ id: pointEntries.id })
        .from(pointEntries)
        .innerJoin(progress, eq(pointEntries.progressId, progress.id))
        .where(eq(progress.taskId, taskId)),
    );

    try {
      // batch は 1 つのトランザクションで順に流れるので、3 文のあいだにほかの書き込みは入らない
      const [, deletedTasks, remainingTasks] = await db.batch([
        // 1. 記録がなければ、タスクより先に進捗を消す（進捗 → タスクの外部キーが restrict のため）
        db.delete(progress).where(and(eq(progress.taskId, taskId), noPointEntries)),
        // 2. 同じ条件でタスクを消す
        db
          .delete(tasks)
          .where(and(eq(tasks.id, taskId), noPointEntries))
          .returning({ id: tasks.id }),
        // 3. 消えなかったときに、記録があって残ったのか、もとからないのかを見分ける
        db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).limit(1),
      ]);

      if (deletedTasks.length > 0) {
        // 204では本文を返さない
        return c.body(null, 204);
      }
      if (remainingTasks.length > 0) {
        return c.json({ ok: false, error: "has_point_entries" }, 409);
      }
      return c.json({ ok: false, error: "not_found" }, 404);
    } catch (error) {
      // 条件をすり抜けて外部キーに止められた場合。batch ごと取り消されているので、何も消えていない
      if (isForeignKeyError(error)) {
        return c.json({ ok: false, error: "has_point_entries" }, 409);
      }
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
