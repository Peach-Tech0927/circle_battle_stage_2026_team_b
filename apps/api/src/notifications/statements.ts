import { and, eq, inArray, ne, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import {
  notificationReads,
  notifications,
  pointEntries,
  progress,
  tasks,
  users,
} from "../db/schema";
import { grantableMember } from "../users/member-conditions";

// 承認・非承認・取り消し・タスクの作成・運営にする操作の batch に差し込む、通知（#61）の INSERT。
// どれも「元の書き込みが成功したときだけ、同じ batch の中で 1 行入る」形にする。元の書き込みが 0 行なら通知も 0 行。
// INSERT … SELECT の select の列は、表の定義（db/schema.ts の notifications）と同じ並びにする（drizzle の決まり）。
// seq には null を渡し、SQLite に次の番号を振らせる。

type Db = DrizzleD1Database;

/**
 * 承認の通知。承認の batch の「台帳に足す → 完了にする」のあとに置く。
 * 今回のリクエストで作った付与の行（entryId）があり、その進捗が完了なら、今回の承認が成功している。
 * クイズの合格（#75）でも同じ通知を作る。そのときは操作した運営がいないので adminId は null
 */
export function approvedNotification(
  db: Db,
  {
    notificationId,
    entryId,
    adminId,
    now,
  }: Omit<NotificationInput, "adminId"> & { entryId: string; adminId: string | null },
) {
  return db.insert(notifications).select(
    db
      .select({
        seq: sql<null>`null`.as("seq"),
        id: sql<string>`${notificationId}`.as("id"),
        kind: sql<"approved">`'approved'`.as("kind"),
        recipientId: pointEntries.userId,
        taskId: progress.taskId,
        // 台帳と同じ、付与した時点のタスク名と点数
        title: pointEntries.taskTitle,
        body: sql<null>`null`.as("body"),
        points: pointEntries.points,
        createdBy: sql<string | null>`${adminId}`.as("created_by"),
        createdAt: sql<string>`${now}`.as("created_at"),
        updatedAt: sql<string>`${now}`.as("updated_at"),
      })
      .from(pointEntries)
      .innerJoin(progress, eq(progress.id, pointEntries.progressId))
      .innerJoin(tasks, eq(tasks.id, progress.taskId))
      .where(and(eq(pointEntries.id, entryId), eq(progress.status, "completed"))),
  );
}

/**
 * 承認を取り消したときの、進捗の戻し先。クイズ（#75）は参加中（もう一度答えられる）、ほかの方式は承認待ち（もう一度承認できる）。
 * 方式は作成後に変わらないので、その進捗のタスクの方式で決める。取り消しの UPDATE と通知の条件で同じものを使う
 */
export const reversedProgressStatus = sql<
  "in_progress" | "submitted"
>`(case when (select t.submission_method from tasks t where t.id = ${progress.taskId}) = 'quiz' then 'in_progress' else 'submitted' end)`;

/**
 * 承認の取り消しの通知。取り消しの batch の「取り消しの行を足す → 進捗を戻す」のあとに置く。
 * 今回のリクエストで作った取り消しの行（reversalId）があり、その進捗が方式に合った戻し先（reversedProgressStatus）に戻っていれば、
 * 今回の取り消しが成功している。点数は取り消しの行と同じ（マイナス）
 */
export function reversedNotification(
  db: Db,
  { notificationId, reversalId, adminId, now }: NotificationInput & { reversalId: string },
) {
  return db.insert(notifications).select(
    db
      .select({
        seq: sql<null>`null`.as("seq"),
        id: sql<string>`${notificationId}`.as("id"),
        kind: sql<"reversed">`'reversed'`.as("kind"),
        recipientId: pointEntries.userId,
        taskId: progress.taskId,
        title: pointEntries.taskTitle,
        body: sql<null>`null`.as("body"),
        points: pointEntries.points,
        createdBy: sql<string>`${adminId}`.as("created_by"),
        createdAt: sql<string>`${now}`.as("created_at"),
        updatedAt: sql<string>`${now}`.as("updated_at"),
      })
      .from(pointEntries)
      .innerJoin(progress, eq(progress.id, pointEntries.progressId))
      .where(and(eq(pointEntries.id, reversalId), eq(progress.status, reversedProgressStatus))),
  );
}

/**
 * 非承認・参加から外すの通知。外したあとでは前の状態が分からないので、batch の中で外す UPDATE の**前**に置き、
 * UPDATE と同じ条件（id、参加中か承認待ち、本人が操作者ではない）で作る。
 * batch は 1 つのトランザクションなので、この INSERT と UPDATE のあいだに別の書き込みは入らず、両方が当たるか両方が当たらない。
 * 承認待ちからなら rejected、参加中からなら removed。タイトルはその時点のタスク名
 */
export function releasedNotification(
  db: Db,
  { notificationId, progressId, adminId, now }: NotificationInput & { progressId: string },
) {
  return db.insert(notifications).select(
    db
      .select({
        seq: sql<null>`null`.as("seq"),
        id: sql<string>`${notificationId}`.as("id"),
        kind: sql<
          "rejected" | "removed"
        >`case ${progress.status} when 'submitted' then 'rejected' else 'removed' end`.as("kind"),
        recipientId: progress.userId,
        taskId: progress.taskId,
        title: tasks.title,
        body: sql<null>`null`.as("body"),
        points: sql<null>`null`.as("points"),
        createdBy: sql<string>`${adminId}`.as("created_by"),
        createdAt: sql<string>`${now}`.as("created_at"),
        updatedAt: sql<string>`${now}`.as("updated_at"),
      })
      .from(progress)
      .innerJoin(tasks, eq(tasks.id, progress.taskId))
      .where(releasableProgress(progressId, adminId)),
  );
}

/**
 * 差し戻しの通知（#78）。差し戻しの batch の「参加中に戻す」より前に、同じ条件（returnableProgress）で置く。
 * 直してほしい点は通知に写さず、タスクの詳細で読む（非承認の理由と同じ）
 */
export function returnedNotification(
  db: Db,
  { notificationId, progressId, adminId, now }: NotificationInput & { progressId: string },
) {
  return db.insert(notifications).select(
    db
      .select({
        seq: sql<null>`null`.as("seq"),
        id: sql<string>`${notificationId}`.as("id"),
        kind: sql<"returned">`'returned'`.as("kind"),
        recipientId: progress.userId,
        taskId: progress.taskId,
        title: tasks.title,
        body: sql<null>`null`.as("body"),
        points: sql<null>`null`.as("points"),
        createdBy: sql<string>`${adminId}`.as("created_by"),
        createdAt: sql<string>`${now}`.as("created_at"),
        updatedAt: sql<string>`${now}`.as("updated_at"),
      })
      .from(progress)
      .innerJoin(tasks, eq(tasks.id, progress.taskId))
      .where(returnableProgress(progressId, adminId)),
  );
}

/**
 * 運営になった通知。運営にする UPDATE のあとでは「今回運営にした」と「前から運営だった」を見分けられないので、
 * batch の中で UPDATE の**前**に、同じ条件（grantableMember）で置く（releasedNotification と同じ）。
 * title は必須なので固定の文を入れる（画面は kind から文を組み立て、この値は使わない）
 */
export function adminGrantedNotification(
  db: Db,
  { notificationId, userId, adminId, now }: NotificationInput & { userId: string },
) {
  return db.insert(notifications).select(
    db
      .select({
        seq: sql<null>`null`.as("seq"),
        id: sql<string>`${notificationId}`.as("id"),
        kind: sql<"admin_granted">`'admin_granted'`.as("kind"),
        recipientId: users.id,
        taskId: sql<null>`null`.as("task_id"),
        title: sql<string>`'運営になりました'`.as("title"),
        body: sql<null>`null`.as("body"),
        points: sql<null>`null`.as("points"),
        createdBy: sql<string>`${adminId}`.as("created_by"),
        createdAt: sql<string>`${now}`.as("created_at"),
        updatedAt: sql<string>`${now}`.as("updated_at"),
      })
      .from(users)
      .where(grantableMember(db, userId, adminId)),
  );
}

/** 差し戻せる進捗（ほかの人の承認待ち）の条件。参加中に戻す UPDATE と通知の INSERT で同じものを使う */
export const returnableProgress = (progressId: string, adminId: string) =>
  and(eq(progress.id, progressId), eq(progress.status, "submitted"), ne(progress.userId, adminId));

/** 非承認で外せる進捗の条件。外す UPDATE と通知の INSERT で同じものを使う */
export const releasableProgress = (progressId: string, adminId: string) =>
  and(
    eq(progress.id, progressId),
    inArray(progress.status, ["in_progress", "submitted"]),
    ne(progress.userId, adminId),
  );

/**
 * タスクの公開（open で作ったとき）の通知と、作成者の既読の行。タスクの INSERT と同じ batch に、そのあとに置く。
 * 「自分が作ったタスクの公開」は作成者には最初から既読の扱いにする
 */
export function taskPublishedStatements(
  db: Db,
  {
    notificationId,
    task,
    adminId,
    now,
  }: NotificationInput & { task: { id: string; title: string; rewardPoints: number } },
) {
  return [
    db.insert(notifications).values({
      id: notificationId,
      kind: "task_published",
      taskId: task.id,
      title: task.title,
      points: task.rewardPoints,
      createdBy: adminId,
      createdAt: now,
      updatedAt: now,
    }),
    db.insert(notificationReads).values({ userId: adminId, notificationId, readAt: now }),
  ] as const;
}

/** どの通知でも要る値。通知の ID はリクエストごとに crypto.randomUUID() で作る */
type NotificationInput = { notificationId: string; adminId: string; now: string };
