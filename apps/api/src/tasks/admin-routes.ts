import { closesAtPastIssues, createTaskSchema, updateTaskSchema } from "@app/shared";
import { and, eq, inArray, notExists } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { pointEntries, progress, submissionImages, tasks } from "../db/schema";
import { jsonBodyLimit } from "../body-limit";
import { notifyTaskPublished, runAfterResponse } from "../discord/notify";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";
import { taskPublishedStatements } from "../notifications/statements";
import { deleteImageObjectsAfterResponse } from "./submission-images";
import { insertQuiz } from "./quiz";
import { editTask } from "./task-edit";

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
  .post("/", jsonBodyLimit, jsonInput(createTaskSchema), async (c) => {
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
    // クイズの問題（#75）はタスクの列ではないので分け、同じ batch で quizzes に入れる（応答にも含めない）
    const { quiz, ...fields } = input;
    const task = {
      ...fields,
      id: crypto.randomUUID(),
      createdBy: user.id,
      createdAt: now,
      updatedAt: now,
    };

    try {
      const insertTask = db.insert(tasks).values(task);
      // クイズの問題は、タスクと同じ batch（1 つのトランザクション）で入れる。問題のないクイズのタスクが残らないように
      const quizStatements = quiz ? [insertQuiz(db, task.id, quiz.questions, now)] : [];
      if (task.status === "open") {
        // open で作ったときだけ、全員向けの「新しいタスクの公開」の通知を同じ batch で作る（#61）。
        // closed で作ったタスクと、あとから open に変えたタスクでは作らない
        await db.batch([
          insertTask,
          ...quizStatements,
          ...taskPublishedStatements(db, {
            notificationId: crypto.randomUUID(),
            task,
            adminId: user.id,
            now,
          }),
        ]);
        // メンバー向けの Discord 通知。応答を返したあとに送り、失敗しても作成は取り消さない
        runAfterResponse(
          c,
          notifyTaskPublished(c.env.DISCORD_MEMBER_WEBHOOK_URL, {
            id: task.id,
            title: task.title,
            points: task.rewardPoints,
            origin: new URL(c.req.url).origin,
          }),
        );
      } else {
        await db.batch([insertTask, ...quizStatements]);
      }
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

  // タスクの編集（部分更新）。送った項目だけを変える
  .patch("/:taskId", jsonBodyLimit, jsonInput(updateTaskSchema), async (c) => {
    const input = c.req.valid("json");
    const taskId = c.req.param("taskId");
    const db = drizzle(c.env.DB);

    try {
      const result = await editTask(db, taskId, input, new Date());
      if (result.ok) {
        return c.json(result.task, 200);
      }
      switch (result.error) {
        case "not_found":
          return c.json({ ok: false, error: "not_found" }, 404);
        case "invalid_input":
          return c.json({ ok: false, error: "invalid_input", issues: result.issues }, 400);
        case "edit_conflict":
          // 読んでから書くまでのあいだに別の編集が入った。何も変えていないので、やり直せば通ることがある
          return c.json({ ok: false, error: "edit_conflict" }, 409);
      }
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

  // タスクの削除。台帳に 1 行でも記録があれば消さない（取り消し済みで合計 0 点でも同じ）。
  // 提出物（#75）は、進捗の削除で一緒に消える（submissions.progress_id の ON DELETE CASCADE）。
  // 添付した画像の行も CASCADE で消えるが、R2 から消す分を知るため、進捗の削除の前に同じ条件で DELETE … RETURNING で消す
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
      // batch は 1 つのトランザクションで順に流れるので、文のあいだにほかの書き込みは入らない
      const [removedImages, , deletedTasks, remainingTasks] = await db.batch([
        // 0. 記録がなければ、添付した画像の行を消す（進捗より先に消さないと、CASCADE で先に消えて RETURNING が空になる）
        db
          .delete(submissionImages)
          .where(
            and(
              inArray(
                submissionImages.progressId,
                db.select({ id: progress.id }).from(progress).where(eq(progress.taskId, taskId)),
              ),
              noPointEntries,
            ),
          )
          .returning({ id: submissionImages.id, progressId: submissionImages.progressId }),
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
        deleteImageObjectsAfterResponse(c, removedImages);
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
