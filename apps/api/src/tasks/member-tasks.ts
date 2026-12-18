import type { MemberTask } from "@app/shared";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { progress, tasks, users } from "../db/schema";
import { closedReasonsOf } from "./recruitment";

// メンバー向けの一覧・詳細（GET /api/tasks、GET /api/tasks/:taskId）で返すタスクを読む。
// 募集中かどうかは、参加の API（participation.ts の join）と同じ closedReasonsOf で決める。
// 表示の判定と参加の SQL の条件が食い違わないことは、test/member-tasks.test.ts で確かめている。

/** そのタスクの参加者の数。外れた人（released）を除く。participation.ts で定員を数えるのと同じ条件 */
const participantCountSql = sql<number>`(select count(*) from ${progress} where ${progress.taskId} = ${tasks.id} and ${progress.status} != 'released')`;

/** 一覧・詳細で返す進捗の状態（released は返さない） */
type ActiveStatus = NonNullable<MemberTask["myProgress"]>["status"];

/** 本人の外れていない進捗。索引 progress_active_task_user_unique があるので、1 タスクにつき多くても 1 行 */
const myProgress = alias(progress, "my_progress");

/**
 * メンバー向けのタスクを読む。参加者の数・本人の進捗・作成者も 1 回の問い合わせでまとめて取る（タスクごとに問い合わせない）。
 * taskId を渡すとその 1 件だけ（なければ空の配列）
 */
export async function selectMemberTasks(
  db: DrizzleD1Database,
  userId: string,
  now: string,
  taskId?: string,
): Promise<MemberTask[]> {
  const rows = await db
    .select({
      task: tasks,
      participantCount: participantCountSql,
      // tasks の列（id・status など）と名前がぶつからないよう、別名を付ける。D1 の batch に入れると列の名前で値を取り出すので、あとで batch に入れても崩れないようにしておく
      myProgressId: sql<string | null>`${myProgress.id}`.as("my_progress_id"),
      myProgressStatus: sql<ActiveStatus | null>`${myProgress.status}`.as("my_progress_status"),
      myProgressCreatedAt: sql<string | null>`${myProgress.createdAt}`.as("my_progress_created_at"),
      myProgressUpdatedAt: sql<string | null>`${myProgress.updatedAt}`.as("my_progress_updated_at"),
      creatorId: sql<string | null>`${users.id}`.as("creator_id"),
      creatorName: users.name,
      creatorGithubUsername: users.githubUsername,
      creatorAvatarUrl: users.avatarUrl,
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
    .leftJoin(users, eq(users.id, tasks.createdBy))
    .where(taskId === undefined ? undefined : eq(tasks.id, taskId))
    // 新しいタスクを上に出す。作成日時が同じなら ID で並びを固定する
    .orderBy(desc(tasks.createdAt), asc(tasks.id));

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
      // 作成者が削除されていれば、列がすべて null になる
      creator:
        row.creatorId !== null && row.creatorGithubUsername !== null
          ? {
              id: row.creatorId,
              name: row.creatorName,
              githubUsername: row.creatorGithubUsername,
              avatarUrl: row.creatorAvatarUrl,
            }
          : null,
    };
  });
}
