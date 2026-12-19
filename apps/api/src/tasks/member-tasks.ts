import type { MemberTask } from "@app/shared";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { progress, tasks } from "../db/schema";
import { LIST_READ_LIMIT } from "../list-limit";
import { closedReasonsOf } from "./recruitment";

// メンバー向けの一覧・詳細（GET /api/tasks、GET /api/tasks/:taskId）で返すタスクを読む。
// 募集中かどうかは、参加の API（participation.ts の join）と同じ closedReasonsOf で決める。
// 表示の判定と参加の SQL の条件が食い違わないことは、test/member-tasks.test.ts で確かめている。
// 作成者（created_by）は読まない。タスクを作るのは運営だけなので、返すと誰が運営か分かってしまう（#28 の 6 節）。

/**
 * 返すタスクの列。作成者（created_by）は含めない。
 * getTableColumns から除く形にしないのは、tasks に列が増えてもメンバー向けへ自動で混ざらないようにするため
 */
const memberTaskColumns = {
  id: tasks.id,
  title: tasks.title,
  description: tasks.description,
  rewardPoints: tasks.rewardPoints,
  createdAt: tasks.createdAt,
  updatedAt: tasks.updatedAt,
  status: tasks.status,
  capacity: tasks.capacity,
  closesAt: tasks.closesAt,
  type: tasks.type,
  submissionMethod: tasks.submissionMethod,
};

/**
 * そのタスクの参加者の数。外れた人（released）を除く。participation.ts で定員を数えるのと同じ条件。
 * 運営の参加者の一覧（admin-approval-routes.ts）でも、上限で切る前の人数として使う
 */
export const participantCountSql = sql<number>`(select count(*) from ${progress} where ${progress.taskId} = ${tasks.id} and ${progress.status} != 'released')`;

/** 一覧・詳細で返す進捗の状態（released は返さない） */
type ActiveStatus = NonNullable<MemberTask["myProgress"]>["status"];

/** 本人の外れていない進捗。索引 progress_active_task_user_unique があるので、1 タスクにつき多くても 1 行 */
const myProgress = alias(progress, "my_progress");

/**
 * メンバー向けのタスクを読む問い合わせ。参加者の数・本人の進捗も 1 回の問い合わせでまとめて取る（タスクごとに問い合わせない）。
 * taskId を渡すとその 1 件だけ（なければ空の配列）。
 * 一覧（taskId なし）は、切り捨てたかどうかを見分けるため LIST_READ_LIMIT 件（上限 + 1）まで読む。呼ぶ側で limitList に通す。
 * 結果は toMemberTasks で返す形にする。タスクの詳細は、ほかの読み取りと同じ D1 の batch に入れるため、問い合わせと変換を分けている
 */
export function memberTasksQuery(db: DrizzleD1Database, userId: string, taskId?: string) {
  return (
    db
      .select({
        task: memberTaskColumns,
        // batch では列の名前で値を取り出すので、式のままにせず別名を付ける
        participantCount: sql<number>`${participantCountSql}`.as("participant_count"),
        // tasks の列（id・status など）と名前がぶつからないよう、別名を付ける。D1 の batch に入れると列の名前で値を取り出すので、あとで batch に入れても崩れないようにしておく
        myProgressId: sql<string | null>`${myProgress.id}`.as("my_progress_id"),
        myProgressStatus: sql<ActiveStatus | null>`${myProgress.status}`.as("my_progress_status"),
        myProgressCreatedAt: sql<string | null>`${myProgress.createdAt}`.as(
          "my_progress_created_at",
        ),
        myProgressUpdatedAt: sql<string | null>`${myProgress.updatedAt}`.as(
          "my_progress_updated_at",
        ),
      })
      .from(tasks)
      .leftJoin(
        myProgress,
        and(
          eq(myProgress.taskId, tasks.id),
          eq(myProgress.userId, userId),
          ne(myProgress.status, "released"),
        ),
      )
      .where(taskId === undefined ? undefined : eq(tasks.id, taskId))
      // 新しいタスクを上に出す。作成日時が同じなら ID で並びを固定する
      .orderBy(desc(tasks.createdAt), asc(tasks.id))
      .limit(taskId === undefined ? LIST_READ_LIMIT : 1)
  );
}

type MemberTaskRow = Awaited<ReturnType<typeof memberTasksQuery>>[number];

/** memberTasksQuery の結果を、返す形（MemberTask）にする。募集の状態は now の時点で決める */
export function toMemberTasks(rows: MemberTaskRow[], now: string): MemberTask[] {
  return rows.map((row) => {
    const participantCount = Number(row.participantCount);
    const closedReasons = closedReasonsOf(row.task, participantCount, now);
    return {
      ...row.task,
      participantCount,
      recruitmentStatus: closedReasons.length === 0 ? "open" : "closed",
      closedReasons,
      // 左結合なので、外れていない進捗がなければ列がすべて null になる
      myProgress:
        row.myProgressId !== null &&
        row.myProgressStatus !== null &&
        row.myProgressCreatedAt !== null &&
        row.myProgressUpdatedAt !== null
          ? {
              id: row.myProgressId,
              taskId: row.task.id,
              status: row.myProgressStatus,
              // 外れた行は返さないので、外れた理由はいつも null
              releasedReason: null,
              createdAt: row.myProgressCreatedAt,
              updatedAt: row.myProgressUpdatedAt,
            }
          : null,
    };
  });
}

/** メンバー向けのタスクを読み、返す形にする（一覧で使う） */
export async function selectMemberTasks(
  db: DrizzleD1Database,
  userId: string,
  now: string,
  taskId?: string,
): Promise<MemberTask[]> {
  return toMemberTasks(await memberTasksQuery(db, userId, taskId), now);
}
