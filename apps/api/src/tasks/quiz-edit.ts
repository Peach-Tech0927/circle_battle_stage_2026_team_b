import type { QuizQuestion } from "@app/shared";
import { and, eq, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { quizzes, tasks } from "../db/schema";
import { parseQuestions } from "./quiz";

// クイズの問題の編集（#75 の PR 4）。運営が正解つきで読み、全体を置き換える。HTTP の受け口は admin-quiz-routes.ts。
//
// 置き換えは「読んだときの版（revision）のままなら書く」条件付きの 1 文で、書いたら版を 1 進める。
// 2 人の運営が同じ版から編集したときは、あとの方が 0 行になって 409 edit_conflict になる。
// 版はメンバーの回答の採点にも使っている（quiz.ts の recordQuizAnswer は、採点に使った版と quizzes.revision が
// 等しいときだけ記録と付与を書く）。編集で版が進むので、編集の前に読んだ問題での回答は 409 quiz_changed で断られる。
// 合格した人の進捗・台帳・回答の記録には触らない（quizzes の 1 行だけを書く）

type Db = DrizzleD1Database;

/** 運営が読む・保存したクイズ（正解つき） */
export type AdminQuizRow = { revision: number; questions: QuizQuestion[]; updatedAt: string };

/** 運営向けにクイズを読む。タスクがない・方式がクイズでない・問題の行がないときは undefined（404） */
export async function readAdminQuiz(db: Db, taskId: string): Promise<AdminQuizRow | undefined> {
  const [row] = await db
    .select({
      revision: quizzes.revision,
      questions: quizzes.questions,
      updatedAt: quizzes.updatedAt,
    })
    .from(tasks)
    .innerJoin(quizzes, eq(quizzes.taskId, tasks.id))
    .where(and(eq(tasks.id, taskId), eq(tasks.submissionMethod, "quiz")))
    .limit(1);
  if (!row) return undefined;
  return { ...row, questions: parseQuestions(row.questions) };
}

export type QuizEditResult =
  | { ok: true; quiz: AdminQuizRow }
  | { ok: false; error: "not_found" }
  | { ok: false; error: "edit_conflict" };

/**
 * 読んだときの版（revision）のままなら、問題の全体を置き換えて版を 1 進め、更新日時をいまにする。
 * 競合は版で見分けるので、更新日時は task-edit.ts の nextUpdatedAt のように必ず進める必要はない（いまの時刻を入れる）
 */
export async function replaceQuiz(
  db: Db,
  {
    taskId,
    revision,
    questions,
    now,
  }: { taskId: string; revision: number; questions: QuizQuestion[]; now: string },
): Promise<QuizEditResult> {
  // batch は 1 つのトランザクションで順に流れるので、置き換えと理由の読み取りのあいだにほかの書き込みは入らない
  const [updated, [state]] = await db.batch([
    db
      .update(quizzes)
      .set({
        questions: JSON.stringify(questions),
        revision: sql`${quizzes.revision} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(quizzes.taskId, taskId),
          eq(quizzes.revision, revision),
          // 問題の行はクイズのタスクにしかないが、読み取り（readAdminQuiz）と同じ条件にそろえておく
          sql`exists (select 1 from ${tasks} where ${tasks.id} = ${taskId} and ${tasks.submissionMethod} = 'quiz')`,
        ),
      )
      .returning({
        revision: quizzes.revision,
        questions: quizzes.questions,
        updatedAt: quizzes.updatedAt,
      }),
    // 0 行だったときの理由。クイズのタスクに問題の行が残っているか
    db
      .select({ quizTaskId: sql<string>`${quizzes.taskId}`.as("quiz_task_id") })
      .from(quizzes)
      .innerJoin(tasks, eq(tasks.id, quizzes.taskId))
      .where(and(eq(quizzes.taskId, taskId), eq(tasks.submissionMethod, "quiz")))
      .limit(1),
  ]);

  const [row] = updated;
  // 応答は入力から組み立てず、DB に入った行を返す
  if (row) return { ok: true, quiz: { ...row, questions: parseQuestions(row.questions) } };
  // 問題の行が残っているのに書けなかったのは、あいだに別の編集で版が進んだから。行がなければタスクがない（かクイズでない）
  if (state) return { ok: false, error: "edit_conflict" };
  return { ok: false, error: "not_found" };
}
