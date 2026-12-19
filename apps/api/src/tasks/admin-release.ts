import { ADMIN_RELEASED_TASKS_LIMIT } from "@app/shared";
import { and, desc, eq, gte, isNotNull, ne, notExists, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { pointEntries, progress, tasks } from "../db/schema";

// 運営に外された参加を、外された本人に知らせるための読み取り（#65）。
// 対象は「その人のそのタスクでの直近の参加（progress の行）が運営に外されたもの（released・admin）で、外されてから 30 日以内」。
// 運営の非承認・「参加から外す」・メンバーの無効化で外れた参加は、DB で区別せずどれも対象にする。
// メンバー向けに理由（released_note）を読むのはタスクの詳細だけで、条件はログイン中の本人の ID とタスクの ID に固定する。
// 運営は、参加者の一覧（admin-approval-routes.ts）で別に読む（#78）。

type Db = DrizzleD1Database;

/** 知らせを出す期間。720 時間（30 日）。外された日時がちょうど境界のものも含める */
const ADMIN_RELEASE_VISIBLE_MS = 720 * 60 * 60 * 1000;

/** 知らせを出す期間の始まり（ISO 8601, UTC）。now は 1 回のリクエストの中で同じ値を使う */
export function adminReleaseSince(now: string): string {
  return new Date(Date.parse(now) - ADMIN_RELEASE_VISIBLE_MS).toISOString();
}

/** 同じ人・同じタスクの、あとからの参加を探すための別名 */
const laterProgress = alias(progress, "later_progress");

/**
 * 外された本人の、外されてから期間内の、運営に外された行の条件。
 * 「あとから参加し直していない」は、同じ人・同じタスクで created_at >= その行の updated_at の別の行がないことで表す
 * （参加し直しは必ず外されたあとに新しい行を作るため）。
 * NOT EXISTS の中には admin や期間の条件を入れない。入れると、参加し直して自分で辞退したあとに、古い知らせが戻ってしまう
 */
function adminReleasedCondition(db: Db, userId: string, since: string) {
  return and(
    eq(progress.userId, userId),
    eq(progress.status, "released"),
    eq(progress.releasedReason, "admin"),
    gte(progress.updatedAt, since),
    notExists(
      db
        .select({ one: sql`1` })
        .from(laterProgress)
        .where(
          and(
            eq(laterProgress.userId, progress.userId),
            eq(laterProgress.taskId, progress.taskId),
            ne(laterProgress.id, progress.id),
            gte(laterProgress.createdAt, progress.updatedAt),
          ),
        ),
    ),
  );
}

/** タスクの詳細の adminRelease。本人のそのタスクの分だけを読み、なければ空の配列 */
export function selectAdminRelease(db: Db, userId: string, taskId: string, since: string) {
  return db
    .select({ releasedAt: progress.updatedAt, note: progress.releasedNote })
    .from(progress)
    .where(and(eq(progress.taskId, taskId), adminReleasedCondition(db, userId, since)))
    .orderBy(desc(progress.updatedAt), desc(progress.id))
    .limit(1);
}

/**
 * タスクの詳細の adminReturn。本人が参加中で、その参加が差し戻されたことがあるときだけ 1 行返す（#78）。
 * 依頼し直したら（承認待ち）出さず、取り下げて参加中に戻ったらまた出す（直してほしい点はまだ生きているため）
 */
export function selectAdminReturn(db: Db, userId: string, taskId: string) {
  return db
    .select({ returnedAt: progress.returnedAt, note: progress.returnedNote })
    .from(progress)
    .where(
      and(
        eq(progress.taskId, taskId),
        eq(progress.userId, userId),
        eq(progress.status, "in_progress"),
        isNotNull(progress.returnedAt),
      ),
    )
    .limit(1);
}

/**
 * タスクの詳細の approvalReversedAt。本人の承認待ちが、承認の取り消しで戻ったものなら 1 行返す（#78）。
 * 取り消しは、台帳の行の created_at と進捗の updated_at に同じ日時を書く（admin-approval-routes.ts の reverseStatements）ので、
 * 2 つが同じなら、取り消しのあとに状態が変わっていない。取り下げて依頼し直すと updated_at が変わり、出なくなる
 */
export function selectApprovalReversed(db: Db, userId: string, taskId: string) {
  return db
    .select({ reversedAt: progress.updatedAt })
    .from(progress)
    .innerJoin(pointEntries, eq(pointEntries.progressId, progress.id))
    .where(
      and(
        eq(progress.taskId, taskId),
        eq(progress.userId, userId),
        eq(progress.status, "submitted"),
        eq(pointEntries.reason, "reversal"),
        eq(pointEntries.createdAt, progress.updatedAt),
      ),
    )
    .limit(1);
}

/**
 * マイページの「運営に取り消された参加」。外された日時の新しい順に ADMIN_RELEASED_TASKS_LIMIT 件まで。理由は読まない。
 * D1 の batch では列名で値を取り出すので、progress と tasks の両方にある id は別名にする
 */
export function selectAdminReleasedTasks(db: Db, userId: string, since: string) {
  return db
    .select({
      progressId: sql<string>`${progress.id}`.as("progress_id"),
      task: { id: sql<string>`${tasks.id}`.as("task_id"), title: tasks.title },
      releasedAt: progress.updatedAt,
    })
    .from(progress)
    .innerJoin(tasks, eq(tasks.id, progress.taskId))
    .where(adminReleasedCondition(db, userId, since))
    .orderBy(desc(progress.updatedAt), desc(progress.id))
    .limit(ADMIN_RELEASED_TASKS_LIMIT);
}
