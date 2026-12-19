import {
  ADMIN_RECENT_GRANTS_LIMIT,
  type AdminActionError,
  adminApproveBodySchema,
  adminApproveResponseSchema,
  adminParticipantsResponseSchema,
  adminRecentGrantsResponseSchema,
  adminRejectBodySchema,
  adminRejectResponseSchema,
  adminReturnBodySchema,
  adminReturnResponseSchema,
  adminReverseResponseSchema,
  adminSubmissionCountResponseSchema,
  adminSubmissionDetailSchema,
  adminSubmissionsResponseSchema,
} from "@app/shared";
import { and, asc, count, desc, eq, exists, inArray, ne, notExists, or, sql } from "drizzle-orm";
import { type DrizzleD1Database, drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { Hono } from "hono";
import { jsonBodyLimit } from "../body-limit";
import {
  pointEntries,
  progress,
  quizAttempts,
  submissionImages,
  submissions,
  tasks,
  users,
} from "../db/schema";
import { displayName, notifyMemberApproved, runAfterResponse } from "../discord/notify";
import type { AppEnv } from "../env";
import { optionalJson } from "../json-body";
import { jsonInput } from "../json-input";
import { LIST_READ_LIMIT, limitList } from "../list-limit";
import {
  approvedNotification,
  releasableProgress,
  releasedNotification,
  returnableProgress,
  returnedNotification,
  reversedNotification,
  reversedProgressStatus,
} from "../notifications/statements";
import { participantCountSql } from "./member-tasks";
import { closedReasonsOf } from "./recruitment";
import { resetReviewNotification } from "./review-notify";
import { deleteImageObjectsAfterResponse } from "./submission-images";

// 運営の承認・差し戻し・非承認・承認の取り消しと、運営が見る一覧（#11、#28 の 3・4 節）。
// どの書き込みも「いまの状態がこれなら変える」という条件付きにし、1 件も変わらなかったら成功にしない。
// 承認と取り消しは「条件付きで台帳に行を足す → 足せたときだけ progress を変える」の順に 1 回の batch で流す。
// 逆の順にすると、状態を先に変えたせいで「承認待ちのときだけ」の条件で台帳に 1 行も入らなくなるため。
// サイトで提出するタスク（#75）の承認は、運営が見ていた提出物の版（submissionRevision）がいまの版と同じときだけ通す。
// 非承認（と、メンバーの無効化）で外すときは、同じ batch で、外す UPDATE の直前に同じ条件で提出物を消す。
// 添付した画像（PR 2）の行も、提出物より前に同じ条件で DELETE … RETURNING で消し、外せたら返ってきた行の分だけ応答のあとに R2 から消す。

type Db = DrizzleD1Database;

/** 同じ表を相関サブクエリで引くための別名。外側の表と名前を分ける */
const grants = alias(pointEntries, "grants");
const reversals = alias(pointEntries, "reversals");
const earlierGrants = alias(pointEntries, "earlier_grants");
const grantProgress = alias(progress, "grant_progress");

/** ほかの人に見せてよいユーザーの列（運営の画面でも、運営かどうかは返さない） */
const publicUserColumns = {
  id: users.id,
  githubUsername: users.githubUsername,
  name: users.name,
  avatarUrl: users.avatarUrl,
};

/** 一意制約に当たったかどうか。D1 のエラーは drizzle に包まれて cause に入ることがあるので、cause もたどる */
export function isUniqueError(error: unknown): boolean {
  let current: unknown = error;
  // cause が循環していても止まるよう、たどる深さに上限を付ける
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (current.message.includes("UNIQUE constraint failed")) return true;
    current = current.cause;
  }
  return false;
}

/**
 * 承認の条件に足す、提出物の版の確認（#75）。「タスクの方式が site でない、または、その進捗の提出物の版が submissionRevision と等しい」。
 * site のタスクで submissionRevision を送らなかったときは、等しくならないので承認しない
 */
const submissionRevisionMatches = (db: Db, submissionRevision: number | undefined) =>
  submissionRevision === undefined
    ? ne(tasks.submissionMethod, "site")
    : or(
        ne(tasks.submissionMethod, "site"),
        exists(
          db
            .select({ one: sql`1` })
            .from(submissions)
            .where(
              and(
                eq(submissions.progressId, progress.id),
                eq(submissions.revision, submissionRevision),
              ),
            ),
        ),
      );

/** その付与の行（grants）が取り消されていないか */
const notReversed = (db: Db, grant: typeof grants | typeof pointEntries) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(reversals)
      .where(eq(reversals.reversesEntryId, grant.id)),
  );

/**
 * 「同じ人・同じタスクに、取り消されていない付与がない」（外れて参加し直した別の progress の分も含める）。
 * 外側の問い合わせの progress の行について見る。運営の承認と、クイズの合格（quiz.ts、#75）の付与で同じ条件を使う
 */
export const noActiveTaskGrant = (db: Db) =>
  notExists(
    db
      .select({ one: sql`1` })
      .from(grants)
      .innerJoin(grantProgress, eq(grantProgress.id, grants.progressId))
      .where(
        and(
          eq(grantProgress.taskId, progress.taskId),
          eq(grantProgress.userId, progress.userId),
          eq(grants.reason, "task"),
          notReversed(db, grants),
        ),
      ),
  );

/**
 * タスクの付与の dedupe_key。n は「その progress の付与の行の数 + 1」を SQL の中で数える（外側の問い合わせの progress の行）。
 * 同時に同じ n になっても、dedupe_key の一意で 1 行しか入らない。運営の承認とクイズの合格で同じ作り方にする
 */
export const grantDedupeKey = (db: Db) => {
  const grantCount = db
    .select({ n: sql<number>`count(*)` })
    .from(earlierGrants)
    .where(and(eq(earlierGrants.progressId, progress.id), eq(earlierGrants.reason, "task")));
  return sql<string>`'grant:' || ${progress.id} || ':' || ((${grantCount}) + 1)`.as("dedupe_key");
};

/**
 * 承認の INSERT … SELECT。条件をすべて満たすときだけ、付与の行を 1 行足す。
 * - その progress が承認待ち（submitted）
 * - その progress の本人が操作者ではない
 * - 同じ人・同じタスクに、取り消されていない付与がない（外れて参加し直した別の progress の分も含める）
 * - サイトで提出するタスクなら、提出物の版が運営の見ていた版（submissionRevision）と等しい（#75）
 * 点数とタスク名は、この時点の tasks から引く（再承認も再承認の時点の配点）。
 * dedupe_key の n は「その progress の付与の行の数 + 1」を SQL の中で数える。
 * 2 人の運営が同時に承認して同じ n になっても、dedupe_key の一意で 1 行しか入らない
 */
export function approveStatements(
  db: Db,
  {
    entryId,
    progressId,
    adminId,
    now,
    submissionRevision,
  }: ActionInput & { entryId: string; submissionRevision?: number },
) {
  const insertGrant = db
    .insert(pointEntries)
    .select(
      db
        .select({
          // insert … select の列は、表の定義と同じ並びにする（drizzle の決まり）
          id: sql<string>`${entryId}`.as("id"),
          userId: progress.userId,
          points: tasks.rewardPoints,
          reason: sql<"task">`'task'`.as("reason"),
          progressId: progress.id,
          // タスクの付与は出会いに結び付かない
          encounterId: sql<null>`null`.as("encounter_id"),
          reversesEntryId: sql<null>`null`.as("reverses_entry_id"),
          taskTitle: tasks.title,
          dedupeKey: grantDedupeKey(db),
          createdBy: sql<string>`${adminId}`.as("created_by"),
          createdAt: sql<string>`${now}`.as("created_at"),
        })
        .from(progress)
        .innerJoin(tasks, eq(tasks.id, progress.taskId))
        .where(
          and(
            eq(progress.id, progressId),
            eq(progress.status, "submitted"),
            ne(progress.userId, adminId),
            submissionRevisionMatches(db, submissionRevision),
            noActiveTaskGrant(db),
          ),
        ),
    )
    .returning({
      id: pointEntries.id,
      userId: pointEntries.userId,
      points: pointEntries.points,
      taskTitle: pointEntries.taskTitle,
      createdAt: pointEntries.createdAt,
    });

  // この batch で足した行があるときだけ完了にする。「前からある台帳の行」では更新しないよう、今回の行 ID で確かめる
  const complete = db
    .update(progress)
    .set({ status: "completed", updatedAt: now })
    .where(
      and(
        eq(progress.id, progressId),
        eq(progress.status, "submitted"),
        exists(
          db
            .select({ one: sql`1` })
            .from(pointEntries)
            .where(eq(pointEntries.id, entryId)),
        ),
      ),
    )
    .returning({ id: progress.id });

  return { insertGrant, complete };
}

/**
 * 取り消しの INSERT … SELECT。指定した付与の行を元に、符号を反転した行を 1 行足す。
 * 人・進捗・タスク名は元の行から引き、リクエストからは受け取らない。条件は
 * - 元の行がタスク完了の付与（reason = task）で、まだ取り消されていない
 * - その progress が完了（completed）
 * - その progress の本人が操作者ではない
 * 「いま有効な付与」を探して取り消す形にしないのは、取り消し → 再承認のあとに届いた古い要求が、新しい付与を消さないようにするため
 */
export function reverseStatements(
  db: Db,
  {
    entryId,
    reversalId,
    adminId,
    now,
  }: { entryId: string; reversalId: string } & Omit<ActionInput, "progressId">,
) {
  const insertReversal = db
    .insert(pointEntries)
    .select(
      db
        .select({
          id: sql<string>`${reversalId}`.as("id"),
          userId: grants.userId,
          points: sql<number>`-${grants.points}`.as("points"),
          reason: sql<"reversal">`'reversal'`.as("reason"),
          progressId: grants.progressId,
          // 元の行はタスクの付与（reason = task）なので空。CHECK の「取り消す付与と同じ側」に合わせて元の行から写す
          encounterId: grants.encounterId,
          reversesEntryId: grants.id,
          taskTitle: grants.taskTitle,
          dedupeKey: sql<string>`'reverse:' || ${grants.id}`.as("dedupe_key"),
          createdBy: sql<string>`${adminId}`.as("created_by"),
          createdAt: sql<string>`${now}`.as("created_at"),
        })
        .from(grants)
        .innerJoin(progress, eq(progress.id, grants.progressId))
        .where(
          and(
            eq(grants.id, entryId),
            eq(grants.reason, "task"),
            notReversed(db, grants),
            eq(progress.status, "completed"),
            ne(progress.userId, adminId),
          ),
        ),
    )
    .returning({
      id: pointEntries.id,
      userId: pointEntries.userId,
      points: pointEntries.points,
      taskTitle: pointEntries.taskTitle,
      createdAt: pointEntries.createdAt,
      progressId: pointEntries.progressId,
    });

  // この batch で足した取り消しの行があるときだけ、その行の進捗を戻す。
  // 戻し先は方式で決める（クイズは参加中、ほかは承認待ち。#75）。応答はこの UPDATE が返した状態で決める
  const revert = db
    .update(progress)
    .set({ status: reversedProgressStatus, updatedAt: now })
    .where(
      and(
        eq(progress.status, "completed"),
        eq(
          progress.id,
          db
            .select({ progressId: pointEntries.progressId })
            .from(pointEntries)
            .where(eq(pointEntries.id, reversalId)),
        ),
      ),
    )
    .returning({ id: progress.id, status: progress.status });

  return { insertReversal, revert };
}

type ActionInput = { progressId: string; adminId: string; now: string };

/**
 * 0 件だった操作の理由を見分けるための、操作後の progress の状態と本人。
 * D1 の batch では結果を列名をキーにしたオブジェクトで受け取るので、同じ名前の列を並べない
 */
const selectProgressState = (db: Db, progressId: string) =>
  db
    .select({ status: progress.status, userId: progress.userId })
    .from(progress)
    .where(eq(progress.id, progressId))
    .limit(1);

/** 断るときの応答 */
type Failure = { status: 403 | 404 | 409; error: AdminActionError | "not_found" };

/** 0 件だった承認・差し戻し・非承認の理由 */
function progressFailure(
  state: { status: string; userId: string } | undefined,
  adminId: string,
): Failure {
  if (!state) return { status: 404, error: "not_found" };
  if (state.userId === adminId) return { status: 403, error: "own_progress" };
  return { status: 409, error: "invalid_state" };
}

export const adminApprovalRoutes = new Hono<AppEnv>()

  // 承認待ちの一覧。判定の依頼が古い順（同じ日時なら ID 順）に上限（LIST_LIMIT）件まで
  .get("/submissions", async (c) => {
    const db = drizzle(c.env.DB);
    const rows = await db
      .select({
        progressId: progress.id,
        user: publicUserColumns,
        task: {
          id: tasks.id,
          title: tasks.title,
          type: tasks.type,
          rewardPoints: tasks.rewardPoints,
          submissionMethod: tasks.submissionMethod,
        },
        joinedAt: progress.createdAt,
        submittedAt: progress.updatedAt,
      })
      .from(progress)
      .innerJoin(users, eq(users.id, progress.userId))
      .innerJoin(tasks, eq(tasks.id, progress.taskId))
      .where(eq(progress.status, "submitted"))
      .orderBy(asc(progress.updatedAt), asc(progress.id))
      .limit(LIST_READ_LIMIT);
    return c.json(adminSubmissionsResponseSchema.parse(limitList(rows)), 200);
  })

  // 承認待ちの件数。運営のナビとホームに出す。一覧と違い、上限で切らずに数える（#78）
  .get("/submissions/count", async (c) => {
    const [row] = await drizzle(c.env.DB)
      .select({ count: count() })
      .from(progress)
      .where(eq(progress.status, "submitted"));
    return c.json(adminSubmissionCountResponseSchema.parse({ count: row?.count ?? 0 }), 200);
  })

  // 最近の承認（有効な付与）。新しい順。承認画面から取り消せるようにするため
  .get("/recent-grants", async (c) => {
    const db = drizzle(c.env.DB);
    const rows = await db
      .select({
        entryId: pointEntries.id,
        points: pointEntries.points,
        createdAt: pointEntries.createdAt,
        progressId: progress.id,
        taskId: progress.taskId,
        taskTitle: pointEntries.taskTitle,
        submissionMethod: tasks.submissionMethod,
        user: publicUserColumns,
      })
      .from(pointEntries)
      .innerJoin(progress, eq(progress.id, pointEntries.progressId))
      // 進捗はタスクの削除で消える（外部キーの cascade）ので、進捗があればタスクもある
      .innerJoin(tasks, eq(tasks.id, progress.taskId))
      .innerJoin(users, eq(users.id, pointEntries.userId))
      .where(and(eq(pointEntries.reason, "task"), notReversed(db, pointEntries)))
      .orderBy(desc(pointEntries.createdAt), desc(pointEntries.id))
      .limit(ADMIN_RECENT_GRANTS_LIMIT);
    return c.json(adminRecentGrantsResponseSchema.parse({ items: rows }), 200);
  })

  // タスクごとの参加者（参加中・承認待ち・完了）を、参加した順に上限（LIST_LIMIT）人まで。完了には有効な付与の行を付ける。
  // 募集の状態は、メンバー向けの一覧・詳細と同じ closedReasonsOf で決める（満員・締め切りも反映する）。
  // 外れた参加（辞退・運営が外した）は、書いた理由と一緒に別の配列で返す。理由を見られるのは本人と運営だけ（#78）
  .get("/tasks/:taskId/participants", async (c) => {
    const taskId = c.req.param("taskId");
    const now = new Date().toISOString();
    const db = drizzle(c.env.DB);
    const [taskRows, rows, releasedRows] = await db.batch([
      db
        .select({
          id: tasks.id,
          title: tasks.title,
          description: tasks.description,
          type: tasks.type,
          rewardPoints: tasks.rewardPoints,
          submissionMethod: tasks.submissionMethod,
          status: tasks.status,
          capacity: tasks.capacity,
          closesAt: tasks.closesAt,
          // 一覧は上限で切るので、定員と比べる人数は別に数える（定員は上限より大きくできる）。
          // JOIN のない select では drizzle が列の表名を落とすので、入れ子の sql で包んでいる。
          // 外すとサブクエリの中の id が progress.id に解決されて常に 0 人になるので、外さない
          participantCount: sql<number>`${participantCountSql}`
            .mapWith(Number)
            .as("participant_count"),
        })
        .from(tasks)
        .where(eq(tasks.id, taskId))
        .limit(1),
      // 進捗・ユーザー・台帳を 1 本の SQL で読む（参加者ごとに問い合わせない）。
      // 有効な付与は 1 つの進捗に多くても 1 行なので、左結合しても行は増えない。
      // batch では同じ名前の列を取り違えるので、id・status・created_at などは別名にする
      db
        .select({
          progressId: sql<string>`${progress.id}`.as("progress_id"),
          status: sql<"in_progress" | "submitted" | "completed">`${progress.status}`.as(
            "progress_status",
          ),
          joinedAt: sql<string>`${progress.createdAt}`.as("joined_at"),
          updatedAt: sql<string>`${progress.updatedAt}`.as("progress_updated_at"),
          returnedAt: progress.returnedAt,
          returnedNote: progress.returnedNote,
          user: {
            id: sql<string>`${users.id}`.as("user_id"),
            githubUsername: users.githubUsername,
            name: users.name,
            avatarUrl: users.avatarUrl,
          },
          grantId: sql<string | null>`${grants.id}`.as("grant_id"),
          grantPoints: sql<number | null>`${grants.points}`.as("grant_points"),
          grantCreatedAt: sql<string | null>`${grants.createdAt}`.as("grant_created_at"),
          // サイトで提出した内容の行があるか（#75）。画面は承認待ち・完了のときだけ「提出物を見る」を出す
          hasSubmission:
            sql<number>`exists (select 1 from ${submissions} where ${submissions.progressId} = ${progress.id})`
              .mapWith(Number)
              .as("has_submission"),
          // クイズ（#75）に回答した回数。クイズでないタスクでは 0
          quizAttemptCount:
            sql<number>`(select count(*) from ${quizAttempts} where ${quizAttempts.progressId} = ${progress.id})`
              .mapWith(Number)
              .as("quiz_attempt_count"),
        })
        .from(progress)
        .innerJoin(users, eq(users.id, progress.userId))
        .leftJoin(
          grants,
          and(
            eq(grants.progressId, progress.id),
            eq(grants.reason, "task"),
            eq(progress.status, "completed"),
            notReversed(db, grants),
          ),
        )
        .where(
          and(
            eq(progress.taskId, taskId),
            inArray(progress.status, ["in_progress", "submitted", "completed"]),
          ),
        )
        .orderBy(asc(progress.createdAt), asc(progress.id))
        .limit(LIST_READ_LIMIT),
      // 外れた参加。外れた日時（updated_at）の新しい順。同じ人が何度も外れていれば、その数だけ並ぶ
      db
        .select({
          progressId: sql<string>`${progress.id}`.as("progress_id"),
          user: {
            id: sql<string>`${users.id}`.as("user_id"),
            githubUsername: users.githubUsername,
            name: users.name,
            avatarUrl: users.avatarUrl,
          },
          releasedReason: progress.releasedReason,
          joinedAt: sql<string>`${progress.createdAt}`.as("joined_at"),
          releasedAt: sql<string>`${progress.updatedAt}`.as("released_at"),
          note: progress.releasedNote,
        })
        .from(progress)
        .innerJoin(users, eq(users.id, progress.userId))
        .where(and(eq(progress.taskId, taskId), eq(progress.status, "released")))
        .orderBy(desc(progress.updatedAt), desc(progress.id))
        .limit(LIST_READ_LIMIT),
    ]);
    const [task] = taskRows;
    if (!task) return c.json({ ok: false, error: "not_found" }, 404);
    const { items, truncated } = limitList(rows);
    const released = limitList(releasedRows);
    const response = adminParticipantsResponseSchema.parse({
      task: {
        id: task.id,
        title: task.title,
        description: task.description,
        type: task.type,
        rewardPoints: task.rewardPoints,
        submissionMethod: task.submissionMethod,
        status: task.status,
        closedReasons: closedReasonsOf(task, task.participantCount, now),
      },
      truncated,
      released: released.items,
      releasedTruncated: released.truncated,
      participants: items.map(
        ({ grantId, grantPoints, grantCreatedAt, hasSubmission, quizAttemptCount, ...row }) => ({
          ...row,
          hasSubmission: Number(hasSubmission) === 1,
          quizAttemptCount: Number(quizAttemptCount),
          lastReturn:
            row.returnedAt !== null && row.returnedNote !== null
              ? { returnedAt: row.returnedAt, note: row.returnedNote }
              : null,
          grant:
            grantId !== null && grantPoints !== null && grantCreatedAt !== null
              ? { entryId: grantId, points: grantPoints, createdAt: grantCreatedAt }
              : null,
        }),
      ),
    });
    return c.json(response, 200);
  })

  // 提出物の詳細（#75）。運営が内容を確かめて承認・非承認する画面で使う。進捗がなければ 404。
  // 提出物を返すのは承認待ちか完了のときだけ（本人が取り下げて参加中に戻した内容は見せない）。自分の進捗の提出物も読める
  .get("/progress/:progressId/submission", async (c) => {
    const progressId = c.req.param("progressId");
    const db = drizzle(c.env.DB);
    // 提出物と画像を同じ batch（1 つのトランザクション）で読む。batch で列を取り違えないよう、同じ名前の列には別名を付ける
    const [[row], images] = await db.batch([
      db
        .select({
          progressId: sql<string>`${progress.id}`.as("progress_id"),
          status: sql<
            "in_progress" | "submitted" | "completed" | "released"
          >`${progress.status}`.as("progress_status"),
          joinedAt: sql<string>`${progress.createdAt}`.as("joined_at"),
          submittedAt: sql<string>`${progress.updatedAt}`.as("submitted_at"),
          user: {
            id: sql<string>`${users.id}`.as("user_id"),
            githubUsername: users.githubUsername,
            name: users.name,
            avatarUrl: users.avatarUrl,
          },
          task: {
            id: sql<string>`${tasks.id}`.as("task_id"),
            title: tasks.title,
            type: tasks.type,
            rewardPoints: tasks.rewardPoints,
            submissionMethod: tasks.submissionMethod,
          },
          body: submissions.body,
          revision: submissions.revision,
          submissionCreatedAt: sql<string | null>`${submissions.createdAt}`.as(
            "submission_created_at",
          ),
          submissionUpdatedAt: sql<string | null>`${submissions.updatedAt}`.as(
            "submission_updated_at",
          ),
          grantId: sql<string | null>`${grants.id}`.as("grant_id"),
          grantPoints: sql<number | null>`${grants.points}`.as("grant_points"),
          grantCreatedAt: sql<string | null>`${grants.createdAt}`.as("grant_created_at"),
        })
        .from(progress)
        .innerJoin(users, eq(users.id, progress.userId))
        .innerJoin(tasks, eq(tasks.id, progress.taskId))
        .leftJoin(
          submissions,
          and(
            eq(submissions.progressId, progress.id),
            inArray(progress.status, ["submitted", "completed"]),
          ),
        )
        // 有効な付与は 1 つの進捗に多くても 1 行なので、左結合しても行は増えない
        .leftJoin(
          grants,
          and(
            eq(grants.progressId, progress.id),
            eq(grants.reason, "task"),
            eq(progress.status, "completed"),
            notReversed(db, grants),
          ),
        )
        .where(eq(progress.id, progressId))
        .limit(1),
      // 添付した画像（#75）。並びの順に。提出物を返さない状態（取り下げ・外れた）では使わない
      db
        .select({
          id: submissionImages.id,
          contentType: submissionImages.contentType,
          byteSize: submissionImages.byteSize,
        })
        .from(submissionImages)
        .where(eq(submissionImages.progressId, progressId))
        .orderBy(asc(submissionImages.position)),
    ]);
    if (!row) return c.json({ ok: false, error: "not_found" }, 404);
    const {
      body,
      revision,
      submissionCreatedAt,
      submissionUpdatedAt,
      grantId,
      grantPoints,
      grantCreatedAt,
      ...rest
    } = row;
    const response = adminSubmissionDetailSchema.parse({
      ...rest,
      submission:
        body !== null &&
        revision !== null &&
        submissionCreatedAt !== null &&
        submissionUpdatedAt !== null
          ? {
              body,
              images,
              revision,
              createdAt: submissionCreatedAt,
              updatedAt: submissionUpdatedAt,
            }
          : null,
      grant:
        grantId !== null && grantPoints !== null && grantCreatedAt !== null
          ? { entryId: grantId, points: grantPoints, createdAt: grantCreatedAt }
          : null,
    });
    return c.json(response, 200);
  })

  // 承認。承認待ちだけを完了にし、台帳に付与の行を足す。
  // 本文 { submissionRevision } は任意（#75）。サイトで提出するタスクでは、運営が見ていた提出物の版を送る。本文なしは、いままでどおり通す
  .post(
    "/progress/:progressId/approve",
    jsonBodyLimit,
    optionalJson(adminApproveBodySchema),
    async (c) => {
      // requireAdmin を通っているので必ずログイン済み。型の上で null を外すために確かめる
      const admin = c.var.user;
      if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
      const progressId = c.req.param("progressId");
      const { submissionRevision } = c.req.valid("json");
      const db = drizzle(c.env.DB);
      const entryId = crypto.randomUUID();
      const now = new Date().toISOString();
      const { insertGrant, complete } = approveStatements(db, {
        entryId,
        progressId,
        adminId: admin.id,
        now,
        submissionRevision,
      });

      try {
        // batch は 1 つのトランザクションで順に流れるので、途中にほかの書き込みは入らない
        const [inserted, completed, , [state]] = await db.batch([
          insertGrant,
          complete,
          // 本人あての通知（#61）。今回の付与の行が入って完了になったときだけ 1 行入る
          approvedNotification(db, {
            notificationId: crypto.randomUUID(),
            entryId,
            adminId: admin.id,
            now,
          }),
          // 0 件だったときの理由と、通知に出す名前を読む。users.id は選ばない（progress.user_id と同じ列名にしないため）。
          // 理由の見分けに、タスクの方式といまの提出物の版も読む（#75）
          db
            .select({
              status: progress.status,
              userId: progress.userId,
              name: users.name,
              githubUsername: users.githubUsername,
              submissionMethod: tasks.submissionMethod,
              revision: submissions.revision,
            })
            .from(progress)
            .innerJoin(users, eq(users.id, progress.userId))
            .innerJoin(tasks, eq(tasks.id, progress.taskId))
            .leftJoin(submissions, eq(submissions.progressId, progress.id))
            .where(eq(progress.id, progressId))
            .limit(1),
        ]);
        const [entry] = inserted;
        if (entry && completed.length > 0) {
          // メンバー向けの Discord 通知（#28 の 7 節）。応答を返したあとに送り、失敗しても承認は取り消さない
          if (state) {
            runAfterResponse(
              c,
              notifyMemberApproved(c.env.DISCORD_MEMBER_WEBHOOK_URL, {
                name: displayName(state.name, state.githubUsername),
                taskTitle: entry.taskTitle,
                points: entry.points,
              }),
            );
          }
          return c.json(
            adminApproveResponseSchema.parse({ ok: true, progressId, status: "completed", entry }),
            200,
          );
        }
        if (state && state.status === "submitted" && state.userId !== admin.id) {
          // サイトで提出するタスクで、運営が見ていた版といまの版が違う（見たあとに本人が直した、版を送っていない）。
          // 付与がすでにあるかより先に見る（読み直してもらえば、どちらの理由でも最新の状態が分かる）
          if (state.submissionMethod === "site" && state.revision !== submissionRevision) {
            return c.json({ ok: false, error: "submission_changed" }, 409);
          }
          // 台帳に入らなかった理由。承認待ちのままなら、同じ人・同じタスクに有効な付与がすでにある
          return c.json({ ok: false, error: "already_granted" }, 409);
        }
        const failure = progressFailure(state, admin.id);
        return c.json({ ok: false, error: failure.error }, failure.status);
      } catch (error) {
        // 同時に承認して dedupe_key がぶつかった場合。batch ごと取り消されているので、何も変わっていない
        if (isUniqueError(error)) {
          return c.json({ ok: false, error: "already_granted" }, 409);
        }
        console.error("承認に失敗しました", error);
        return c.json({ ok: false, error: "internal_server_error" }, 500);
      }
    },
  )

  // 非承認。参加中・承認待ちを、運営の理由で外す。台帳には触らない。
  // #28 は自分の分の非承認に触れていないが、承認・取り消しとそろえて自分の分はできないことにする。
  // 本文 { reason } は任意で、外された本人に見せる理由（#65）。本文なしは理由なしで、いままでどおり通す。
  // 理由は状態・日時と同じ 1 つの条件付き UPDATE で書く（承認や辞退と競って負けたときに、理由だけが残らないように）
  .post(
    "/progress/:progressId/reject",
    jsonBodyLimit,
    optionalJson(adminRejectBodySchema),
    async (c) => {
      const admin = c.var.user;
      if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
      const progressId = c.req.param("progressId");
      const note = c.req.valid("json").reason ?? null;
      const db = drizzle(c.env.DB);
      const now = new Date().toISOString();

      try {
        const [, removedImages, , released, [state]] = await db.batch([
          // 本人あての通知（#61）。外したあとでは前の状態が分からないので、外す UPDATE の前に同じ条件で作る
          releasedNotification(db, {
            notificationId: crypto.randomUUID(),
            progressId,
            adminId: admin.id,
            now,
          }),
          // 添付した画像の行（#75）を、提出物より前に同じ条件で消す。外せない要求では消えない
          db
            .delete(submissionImages)
            .where(
              inArray(
                submissionImages.progressId,
                db
                  .select({ id: progress.id })
                  .from(progress)
                  .where(releasableProgress(progressId, admin.id)),
              ),
            )
            .returning({ id: submissionImages.id, progressId: submissionImages.progressId }),
          // 提出物（#75）も、外す UPDATE の直前に同じ条件で消す。外せない要求（完了している・自分の分など）では消えない
          db
            .delete(submissions)
            .where(
              inArray(
                submissions.progressId,
                db
                  .select({ id: progress.id })
                  .from(progress)
                  .where(releasableProgress(progressId, admin.id)),
              ),
            ),
          db
            .update(progress)
            .set({
              status: "released",
              releasedReason: "admin",
              releasedNote: note,
              updatedAt: now,
            })
            .where(releasableProgress(progressId, admin.id))
            .returning({ id: progress.id }),
          selectProgressState(db, progressId),
          // 非承認にできたときだけ、その人・そのタスクの通知の間引きを解く（出し直しを 10 分以内でも運営に知らせる）。
          // 「この要求で運営の理由で外した行」は、状態・理由・更新日時がこの要求の値と一致する行で見分ける
          resetReviewNotification(
            db,
            sql`select p.task_id, p.user_id from progress p where p.id = ${progressId} and p.status = 'released' and p.released_reason = 'admin' and p.updated_at = ${now}`,
          ),
        ]);
        if (released.length > 0) {
          deleteImageObjectsAfterResponse(c, removedImages);
          return c.json(
            adminRejectResponseSchema.parse({ ok: true, progressId, status: "released" }),
            200,
          );
        }
        const failure = progressFailure(state, admin.id);
        return c.json({ ok: false, error: failure.error }, failure.status);
      } catch (error) {
        console.error("非承認に失敗しました", error);
        return c.json({ ok: false, error: "internal_server_error" }, 500);
      }
    },
  )

  // 差し戻し（#78）。承認待ちを参加中に戻し、直してほしい点を本人に伝える。参加は続くので、定員の枠は空かない。
  // サイトで提出した内容（#75）は、取り下げと同じく残す（本人が直して出し直せるように）。非承認と同じく、見ていた版は確かめない。
  // 理由は状態・日時と同じ 1 つの条件付き UPDATE で書く（承認・取り下げ・辞退と競って負けたときに、理由だけが残らないように）
  .post(
    "/progress/:progressId/return",
    jsonBodyLimit,
    jsonInput(adminReturnBodySchema),
    async (c) => {
      const admin = c.var.user;
      if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
      const progressId = c.req.param("progressId");
      const note = c.req.valid("json").reason;
      const db = drizzle(c.env.DB);
      const now = new Date().toISOString();

      try {
        const [, returned, [state]] = await db.batch([
          // 本人あての通知。戻したあとでは「承認待ちだった」ことが分からないので、UPDATE の前に同じ条件で作る
          returnedNotification(db, {
            notificationId: crypto.randomUUID(),
            progressId,
            adminId: admin.id,
            now,
          }),
          db
            .update(progress)
            .set({ status: "in_progress", returnedAt: now, returnedNote: note, updatedAt: now })
            .where(returnableProgress(progressId, admin.id))
            .returning({ id: progress.id }),
          selectProgressState(db, progressId),
          // 差し戻せたときだけ、通知の間引きを解く（直して出し直したことを、10 分以内でも運営に知らせる）
          resetReviewNotification(
            db,
            sql`select p.task_id, p.user_id from progress p where p.id = ${progressId} and p.status = 'in_progress' and p.returned_at = ${now} and p.updated_at = ${now}`,
          ),
        ]);
        if (returned.length > 0) {
          return c.json(
            adminReturnResponseSchema.parse({ ok: true, progressId, status: "in_progress" }),
            200,
          );
        }
        const failure = progressFailure(state, admin.id);
        return c.json({ ok: false, error: failure.error }, failure.status);
      } catch (error) {
        console.error("差し戻しに失敗しました", error);
        return c.json({ ok: false, error: "internal_server_error" }, 500);
      }
    },
  )

  // 承認の取り消し。取り消す付与の行の ID を指定し、符号を反転した行を足して、進捗を承認待ち（クイズは参加中。#75）に戻す
  .post("/point-entries/:entryId/reverse", async (c) => {
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    const entryId = c.req.param("entryId");
    const db = drizzle(c.env.DB);
    const reversalId = crypto.randomUUID();
    const now = new Date().toISOString();
    const { insertReversal, revert } = reverseStatements(db, {
      entryId,
      reversalId,
      adminId: admin.id,
      now,
    });

    try {
      const [inserted, reverted, , [state]] = await db.batch([
        insertReversal,
        revert,
        // 本人あての通知（#61）。今回の取り消しの行が入って進捗が戻ったときだけ 1 行入る
        reversedNotification(db, {
          notificationId: crypto.randomUUID(),
          reversalId,
          adminId: admin.id,
          now,
        }),
        // 0 件だったときに理由を見分けるため、元の行と進捗の様子を読む。同じ名前の列は別名にする
        db
          .select({
            reason: pointEntries.reason,
            reversed: exists(
              db
                .select({ one: sql`1` })
                .from(reversals)
                .where(eq(reversals.reversesEntryId, pointEntries.id)),
            )
              .mapWith(Number)
              .as("reversed"),
            progressStatus: sql<string | null>`${progress.status}`.as("progress_status"),
            progressUserId: sql<string | null>`${progress.userId}`.as("progress_user_id"),
          })
          .from(pointEntries)
          .leftJoin(progress, eq(progress.id, pointEntries.progressId))
          .where(eq(pointEntries.id, entryId))
          .limit(1),
        // 取り消せたとき（この要求の取り消しの行が入ったとき）だけ、その人・そのタスクの通知の間引きを解く
        resetReviewNotification(
          db,
          sql`select p.task_id, p.user_id from point_entries e join progress p on p.id = e.progress_id where e.id = ${reversalId}`,
        ),
      ]);
      const [entry] = inserted;
      const [revertedRow] = reverted;
      if (entry?.progressId && revertedRow) {
        const { progressId, ...rest } = entry;
        return c.json(
          adminReverseResponseSchema.parse({
            ok: true,
            progressId,
            status: revertedRow.status,
            entry: rest,
          }),
          200,
        );
      }
      if (!state) return c.json({ ok: false, error: "not_found" }, 404);
      if (state.reason !== "task") return c.json({ ok: false, error: "not_reversible" }, 409);
      if (state.progressUserId === admin.id) {
        return c.json({ ok: false, error: "own_progress" }, 403);
      }
      if (Number(state.reversed) === 1) {
        return c.json({ ok: false, error: "already_reversed" }, 409);
      }
      return c.json({ ok: false, error: "invalid_state" }, 409);
    } catch (error) {
      // 同時に取り消して reverses_entry_id（か dedupe_key）がぶつかった場合。batch ごと取り消されている
      if (isUniqueError(error)) {
        return c.json({ ok: false, error: "already_reversed" }, 409);
      }
      console.error("承認の取り消しに失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  });
