import {
  countCorrect,
  type MemberQuiz,
  type MemberTask,
  type MyProgress,
  type QuizQuestion,
  quizQuestionsSchema,
  type SubmissionMethod,
} from "@app/shared";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { pointEntries, progress, quizAttempts, quizzes, tasks, users } from "../db/schema";
import { approvedNotification } from "../notifications/statements";
import { grantDedupeKey, isUniqueError, noActiveTaskGrant } from "./admin-approval-routes";
import type { ParticipationError } from "./participation";

// クイズ（#75 の PR 3）。問題の保存・メンバーへの配り方・回答の採点と記録・全問正解での自動の付与。
//
// 回答は次の順に流す（HTTP の受け口は quiz-routes.ts）。
//   0. クイズを読み、読んだ版と送られた版を比べる（違えば 409 quiz_changed）。同じなら、読んだ問題で採点する
//   1. 回答の記録を足す。ID はこの要求で作る UUID。条件は「本人の進捗が参加中・本人が有効・問題が採点に使った版のまま」
//   2. 全問正解のときだけ、台帳に付与の行を足す（条件に「1 の記録（この要求の UUID）がある」を入れる）
//      → この要求の付与の行があるときだけ完了にする → 承認と同じ通知を足す
// 1〜2 は 1 回の batch（1 つのトランザクション）で、あとの文は「この要求で作った UUID の行があること」で前の文と結ぶ。
// 日時の一致で「この要求の行」を見分けない。成功の応答と Discord 通知は、batch が返した行で決める。
// 読んだあとに問題が編集されると（#75 の PR 4）、1 の版の条件で記録も付与も入らない（古い問題での合格を書き込まない）。
// 付与の台帳と通知の created_by は NULL（操作した運営がいない）。運営の承認（approveStatements）とは別の関数にし、
// 共有するのは「同じ人・同じタスクに有効な付与がない」（noActiveTaskGrant）と dedupe_key の作り方（grantDedupeKey）だけ。
// 承認の「本人が操作者ではない」（progress.user_id != adminId）は、操作者が NULL だと比較が NULL になって 1 行も入らないので持ち込まない

type Db = DrizzleD1Database;

/** 保存した問題の JSON を読み、共有のスキーマで確かめる（壊れた行は例外にして 500 にする） */
export function parseQuestions(json: string): QuizQuestion[] {
  return quizQuestionsSchema.parse(JSON.parse(json));
}

/** タスクの作成と同じ batch に入れる、クイズの INSERT。版は 1 から */
export function insertQuiz(db: Db, taskId: string, questions: QuizQuestion[], now: string) {
  return db
    .insert(quizzes)
    .values({ taskId, questions: JSON.stringify(questions), revision: 1, updatedAt: now });
}

/**
 * タスクの詳細（GET /api/tasks/:taskId）で読む、クイズと「本人が作ったクイズか」。詳細のほかの読み取りと同じ batch に入れる。
 * 作成者そのものは読まない（返すと誰が運営か分かるため）。本人かどうかの真偽値だけを SQL の中で決める
 */
export function selectMemberQuiz(db: Db, userId: string, taskId: string) {
  return db
    .select({
      revision: quizzes.revision,
      questions: quizzes.questions,
      ownQuiz:
        sql<number>`(${tasks.submissionMethod} = 'quiz' and ${tasks.createdBy} is not null and ${tasks.createdBy} = ${userId})`
          .mapWith(Number)
          .as("own_quiz"),
    })
    .from(tasks)
    .leftJoin(quizzes, eq(quizzes.taskId, tasks.id))
    .where(eq(tasks.id, taskId))
    .limit(1);
}

/**
 * 詳細の応答に足す quiz と ownQuiz。問題は、方式がクイズで本人が参加中のときだけ配る（参加前・完了後・ほかの人には配らない）。
 * 正解（answerIndex）は、ここで問題文と選択肢だけを取り出して落とす（応答のスキーマにも項目がない）
 */
export function memberQuizFields(
  task: MemberTask,
  row: { revision: number | null; questions: string | null; ownQuiz: number } | undefined,
): { quiz: MemberQuiz | null; ownQuiz: boolean } {
  const isQuiz = task.submissionMethod === "quiz";
  const quiz =
    isQuiz && task.myProgress?.status === "in_progress" && row?.questions && row.revision !== null
      ? {
          revision: row.revision,
          questions: parseQuestions(row.questions).map(({ prompt, choices }) => ({
            prompt,
            choices,
          })),
        }
      : null;
  return { quiz, ownQuiz: isQuiz && Number(row?.ownQuiz) === 1 };
}

/** 採点のために読んだクイズ。タスクがなければ undefined、クイズでないタスクなら quiz は null */
export type ReadQuiz = {
  submissionMethod: SubmissionMethod;
  quiz: { revision: number; questions: QuizQuestion[] } | null;
};

/** 回答の 0. クイズを読む */
export async function readQuiz(db: Db, taskId: string): Promise<ReadQuiz | undefined> {
  const [row] = await db
    .select({
      submissionMethod: tasks.submissionMethod,
      revision: quizzes.revision,
      questions: quizzes.questions,
    })
    .from(tasks)
    .leftJoin(quizzes, eq(quizzes.taskId, tasks.id))
    .where(eq(tasks.id, taskId))
    .limit(1);
  if (!row) return undefined;
  return {
    submissionMethod: row.submissionMethod,
    quiz:
      row.revision !== null && row.questions !== null
        ? { revision: row.revision, questions: parseQuestions(row.questions) }
        : null,
  };
}

export type QuizAnswerResult =
  | {
      ok: true;
      passed: boolean;
      correctCount: number;
      questionCount: number;
      progress: MyProgress;
      /** 合格して付いた付与（Discord 通知に使う）。不合格なら null */
      grant: { points: number; taskTitle: string } | null;
    }
  | ParticipationError;

/** 応答に返す進捗の列。batch では列の名前で値を取り出すので、ほかの文と名前がぶつかっても困らない形で 1 文に収める */
const myProgressColumns = {
  id: progress.id,
  taskId: progress.taskId,
  status: progress.status,
  releasedReason: progress.releasedReason,
  createdAt: progress.createdAt,
  updatedAt: progress.updatedAt,
};

/**
 * 回答の 1〜2。採点に使ったクイズ（quiz）は、呼ぶ側が readQuiz で読んで版を確かめたもの。
 * 答えの数と番号の範囲も、呼ぶ側が quizAnswerIssues で確かめてから呼ぶ
 */
export async function recordQuizAnswer(
  db: Db,
  {
    taskId,
    userId,
    quiz,
    answers,
    now,
  }: {
    taskId: string;
    userId: string;
    quiz: { revision: number; questions: QuizQuestion[] };
    answers: readonly number[];
    now: string;
  },
): Promise<QuizAnswerResult> {
  const questionCount = quiz.questions.length;
  const correctCount = countCorrect(quiz.questions, answers);
  const passed = correctCount === questionCount;
  const attemptId = crypto.randomUUID();
  const entryId = crypto.randomUUID();

  /** 本人の、そのタスクの、参加中の進捗で、本人が有効。users と tasks と quizzes を結合した問い合わせで使う */
  const ownActiveInProgress = and(
    eq(progress.taskId, taskId),
    eq(progress.userId, userId),
    eq(progress.status, "in_progress"),
    isNull(users.disabledAt),
    eq(tasks.submissionMethod, "quiz"),
    // 採点に使った版のまま（あいだに問題が編集されていたら入らない）
    eq(quizzes.revision, quiz.revision),
  );

  // 1. 回答の記録。合格・不合格のどちらも残す
  const insertAttempt = db
    .insert(quizAttempts)
    .select(
      db
        .select({
          // insert … select の列は、表の定義と同じ並びにする（drizzle の決まり）
          id: sql<string>`${attemptId}`.as("id"),
          progressId: progress.id,
          quizRevision: sql<number>`${quiz.revision}`.as("quiz_revision"),
          questionCount: sql<number>`${questionCount}`.as("question_count"),
          correctCount: sql<number>`${correctCount}`.as("correct_count"),
          passed: sql<boolean>`${passed ? 1 : 0}`.as("passed"),
          createdAt: sql<string>`${now}`.as("created_at"),
        })
        .from(progress)
        .innerJoin(users, eq(users.id, progress.userId))
        .innerJoin(tasks, eq(tasks.id, progress.taskId))
        .innerJoin(quizzes, eq(quizzes.taskId, progress.taskId))
        .where(ownActiveInProgress),
    )
    .returning({ id: quizAttempts.id });

  // 0 行だったときの理由を見分ける読み取り。本人が有効か、タスクがあるか、いまの問題の版
  const readState = db
    .select({
      active: sql<number>`(${users.disabledAt} is null)`.mapWith(Number).as("user_active"),
      taskExists: sql<number>`exists (select 1 from tasks t where t.id = ${taskId})`
        .mapWith(Number)
        .as("task_exists"),
      quizRevision: sql<
        number | null
      >`(select q.revision from quizzes q where q.task_id = ${taskId})`.as("current_quiz_revision"),
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  // 本人の外れていない進捗（応答に返す。合格したときは完了の行を返すので、これは不合格と失敗の理由に使う）
  const readProgress = db
    .select(myProgressColumns)
    .from(progress)
    .where(
      and(
        eq(progress.taskId, taskId),
        eq(progress.userId, userId),
        ne(progress.status, "released"),
      ),
    )
    .limit(1);

  try {
    if (!passed) {
      const [attempts, [state], [current]] = await db.batch([
        insertAttempt,
        readState,
        readProgress,
      ]);
      if (attempts.length === 0 || !current) return attemptFailure(state, current, quiz.revision);
      return { ok: true, passed, correctCount, questionCount, progress: current, grant: null };
    }

    // 2. 全問正解。付与 → 完了 → 通知。付与の条件に「この要求の回答の記録（attemptId）が合格としてある」を入れて 1 と結ぶ
    const insertGrant = db
      .insert(pointEntries)
      .select(
        db
          .select({
            id: sql<string>`${entryId}`.as("id"),
            userId: progress.userId,
            points: tasks.rewardPoints,
            reason: sql<"task">`'task'`.as("reason"),
            progressId: progress.id,
            encounterId: sql<null>`null`.as("encounter_id"),
            reversesEntryId: sql<null>`null`.as("reverses_entry_id"),
            taskTitle: tasks.title,
            dedupeKey: grantDedupeKey(db),
            // 操作した運営はいない
            createdBy: sql<null>`null`.as("created_by"),
            createdAt: sql<string>`${now}`.as("created_at"),
          })
          .from(progress)
          .innerJoin(users, eq(users.id, progress.userId))
          .innerJoin(tasks, eq(tasks.id, progress.taskId))
          .innerJoin(quizzes, eq(quizzes.taskId, progress.taskId))
          .innerJoin(
            quizAttempts,
            and(
              eq(quizAttempts.progressId, progress.id),
              eq(quizAttempts.id, attemptId),
              eq(quizAttempts.passed, true),
            ),
          )
          .where(and(ownActiveInProgress, noActiveTaskGrant(db))),
      )
      .returning({
        id: pointEntries.id,
        points: pointEntries.points,
        taskTitle: pointEntries.taskTitle,
      });

    // この batch で足した付与の行があるときだけ完了にする（運営の承認・取り消しと同じく、今回の行 ID で確かめる）
    const complete = db
      .update(progress)
      .set({ status: "completed", updatedAt: now })
      .where(
        and(
          eq(progress.status, "in_progress"),
          eq(
            progress.id,
            db
              .select({ progressId: pointEntries.progressId })
              .from(pointEntries)
              .where(eq(pointEntries.id, entryId)),
          ),
        ),
      )
      .returning(myProgressColumns);

    const [attempts, granted, completed, , [state], [current]] = await db.batch([
      insertAttempt,
      insertGrant,
      complete,
      // 本人あての通知（承認と同じ approved）。今回の付与の行が入って完了になったときだけ 1 行入る
      approvedNotification(db, {
        notificationId: crypto.randomUUID(),
        entryId,
        adminId: null,
        now,
      }),
      readState,
      readProgress,
    ]);
    if (attempts.length === 0) return attemptFailure(state, current, quiz.revision);
    const [entry] = granted;
    const [done] = completed;
    if (entry && done) {
      return {
        ok: true,
        passed,
        correctCount,
        questionCount,
        progress: done,
        grant: { points: entry.points, taskTitle: entry.taskTitle },
      };
    }
    // 記録は入ったが付与が入らなかった（同じ人・同じタスクに有効な付与がすでにある）。合格の応答にはしない
    return { error: "already_completed" };
  } catch (error) {
    // 同時の合格で dedupe_key がぶつかった場合。batch ごと取り消されているので、記録も付与も入っていない
    if (isUniqueError(error)) return { error: "already_completed" };
    throw error;
  }
}

/** 回答の記録が入らなかった（1 が 0 行だった）理由 */
function attemptFailure(
  state: { active: number; taskExists: number; quizRevision: number | null } | undefined,
  current: { status: MyProgress["status"] } | undefined,
  revision: number,
): ParticipationError {
  if (!state || Number(state.active) !== 1) return { error: "unauthorized" };
  if (Number(state.taskExists) !== 1) return { error: "not_found" };
  // 採点のために読んだあとに、問題が編集された
  if (state.quizRevision !== null && Number(state.quizRevision) !== revision) {
    return { error: "quiz_changed" };
  }
  if (!current) return { error: "not_participating" };
  return { error: "invalid_transition", status: current.status };
}
