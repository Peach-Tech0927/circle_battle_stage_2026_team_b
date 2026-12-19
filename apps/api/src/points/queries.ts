import { GRANT_REASONS, POINT_PAGE_SIZE, type RankingPeriod, type TaskStatus } from "@app/shared";
import {
  type SQL,
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  lt,
  notExists,
  sql,
} from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { pointEntries, progress, tasks, users } from "../db/schema";
import { LIST_READ_LIMIT } from "../list-limit";
import type { WeekRange } from "./week";

// ポイントの台帳（point_entries）を読むだけの問い合わせ。
// 合計や順位は保存せず、毎回ここで SQL の集計をして返す（#28 の 4 節）。
// どれもユーザー数によらず問い合わせの回数が一定になるよう、1 本の SQL で集計する。

type Db = DrizzleD1Database;

/** 取り消しの行を探すための別名。同じ表を相関サブクエリで引くので、外側と名前を分ける */
const reversals = alias(pointEntries, "reversals");

/** その付与の行を取り消す行があるか */
const reversalExists = (db: Db) =>
  db
    .select({ one: sql`1` })
    .from(reversals)
    .where(eq(reversals.reversesEntryId, pointEntries.id));

/** 有効な獲得: タスク完了か出会いの付与で、取り消されていないもの */
const isValidGrant = (db: Db) =>
  and(inArray(pointEntries.reason, GRANT_REASONS), notExists(reversalExists(db)));

/** ほかの人に見せてよいユーザーの列 */
const publicUserColumns = {
  id: users.id,
  githubUsername: users.githubUsername,
  name: users.name,
  avatarUrl: users.avatarUrl,
};

const sumPoints = sql<number>`sum(${pointEntries.points})`.mapWith(Number);

/** created_at が [start, end) に入るか */
const createdBetween = (start: string, end: string) =>
  and(gte(pointEntries.createdAt, start), lt(pointEntries.createdAt, end));

// ---- カーソル ----

export type Cursor = { createdAt: string; id: string };

/** 行からカーソルを作る。pointCursorSchema（packages/shared）と同じ形にする */
export const encodeCursor = (row: Cursor) => `${row.createdAt}_${row.id}`;

/** pointCursorSchema で形を確かめたあとの文字列を分ける。created_at には `_` が入らないので最初の `_` で切れる */
export function decodeCursor(cursor: string): Cursor {
  const index = cursor.indexOf("_");
  return { createdAt: cursor.slice(0, index), id: cursor.slice(index + 1) };
}

/**
 * カーソルより後ろ（created_at DESC, id DESC の並びで次）の行。
 * 何件目から、ではなく created_at と id で区切るので、途中で行が増えたり取り消されたりしても重複や抜けが出ない。
 * 「a < ? or (a = ? and b < ?)」の形だと SQLite が索引の途中から読み始められないので、行値で比べる
 */
const afterCursor = (cursor: Cursor | undefined): SQL | undefined =>
  cursor
    ? sql`(${pointEntries.createdAt}, ${pointEntries.id}) < (${cursor.createdAt}, ${cursor.id})`
    : undefined;

/** 1 件多く読んだ結果を 1 ページ分に切り、続きがあれば次のカーソルを付ける */
export function toPage<T extends Cursor>(rows: T[]) {
  return toPageBy(rows, POINT_PAGE_SIZE, (row) => row);
}

/**
 * toPage の、件数とカーソルの元の列を選べる版。台帳以外の一覧（運営の出会いの一覧は met_at と id で 50 件ずつ）で使う
 */
export function toPageBy<T>(rows: T[], size: number, cursorOf: (row: T) => Cursor) {
  const items = rows.slice(0, size);
  const last = items.at(-1);
  const nextCursor = rows.length > size && last ? encodeCursor(cursorOf(last)) : null;
  return { items, nextCursor };
}

const newestFirst = [desc(pointEntries.createdAt), desc(pointEntries.id)];

// ---- ランキング・急上昇 ----

/**
 * ランキング。合計が 1 以上の人だけを、合計の多い順に並べる。
 * 同点は RANK() で同じ順位にし、次の順位は飛ばす（1, 1, 3）。同点の中の並びは ID 順で固定する。
 * 切り捨てたかどうかを見分けるため、LIST_READ_LIMIT 人（上限 + 1）まで読む。RANK() は LIMIT の前に全員で計算されるので、
 * 切ったあとも順位は全体の中の順位のまま。本人の順位は一覧に載らないことがあるので、selectStanding で求める
 */
export function selectRanking(db: Db, period: RankingPeriod, week: WeekRange) {
  return db
    .select({
      user: publicUserColumns,
      points: sumPoints,
      rank: sql<number>`rank() over (order by sum(${pointEntries.points}) desc)`.mapWith(Number),
    })
    .from(pointEntries)
    .innerJoin(users, eq(users.id, pointEntries.userId))
    .where(period === "week" ? createdBetween(week.weekStart, week.nextWeekStart) : undefined)
    .groupBy(users.id)
    .having(sql`sum(${pointEntries.points}) >= 1`)
    .orderBy(desc(sumPoints), asc(users.id))
    .limit(LIST_READ_LIMIT);
}

/**
 * 急上昇。先週と今週の行を 1 回だけ読み、今週の合計 − 先週の合計 が大きい順に 3 人。
 * 伸びが 1 以上、かつ今週の合計が 1 以上の人だけ。同じ伸びなら今週の合計が多い順、それも同じなら ID 順
 */
export function selectRising(db: Db, week: WeekRange) {
  const weekPoints = sql<number>`sum(case when ${pointEntries.createdAt} >= ${week.weekStart} then ${pointEntries.points} else 0 end)`;
  const lastWeekPoints = sql<number>`sum(case when ${pointEntries.createdAt} < ${week.weekStart} then ${pointEntries.points} else 0 end)`;
  return db
    .select({
      user: publicUserColumns,
      weekPoints: weekPoints.mapWith(Number),
      lastWeekPoints: lastWeekPoints.mapWith(Number),
    })
    .from(pointEntries)
    .innerJoin(users, eq(users.id, pointEntries.userId))
    .where(createdBetween(week.lastWeekStart, week.nextWeekStart))
    .groupBy(users.id)
    .having(and(sql`${weekPoints} >= 1`, sql`${weekPoints} - ${lastWeekPoints} >= 1`))
    .orderBy(desc(sql`${weekPoints} - ${lastWeekPoints}`), desc(weekPoints), asc(users.id))
    .limit(3);
}

/**
 * 1 人分のユーザー情報と、累計・今週の合計と順位を 1 本の SQL で求める。
 * 順位は「自分より合計が多い人の数 + 1」で、ランキングの RANK() と同じ値になる。合計が 0 以下なら null。
 * 全員の合計から数えるので、ランキングの一覧（上限で切る）に載らない順位でも求められる。
 * ユーザーがいなければ行を返さない（ユーザーのページの 404 の判定にも使う）。
 * 台帳に行がない人も 0 点として返すよう、users を起点に集計結果を左結合する
 */
export function selectStanding(db: Db, userId: string, week: WeekRange) {
  const totals = db.$with("totals").as(
    db
      .select({
        userId: pointEntries.userId,
        total: sql<number>`sum(${pointEntries.points})`.as("total"),
        week: sql<number>`sum(case when ${createdBetween(week.weekStart, week.nextWeekStart)} then ${pointEntries.points} else 0 end)`.as(
          "week",
        ),
      })
      .from(pointEntries)
      .groupBy(pointEntries.userId),
  );
  // 自分の合計。台帳に行がなければ 0
  const myTotal = sql`coalesce("totals"."total", 0)`;
  const myWeek = sql`coalesce("totals"."week", 0)`;
  return db
    .with(totals)
    .select({
      user: publicUserColumns,
      totalPoints: myTotal.mapWith(Number),
      weekPoints: myWeek.mapWith(Number),
      // 比べる相手の行は別名 others で読み、外側の totals（自分の行）と分ける
      totalRank: sql<
        number | null
      >`case when ${myTotal} >= 1 then 1 + (select count(*) from "totals" as "others" where "others"."total" > ${myTotal}) end`,
      weekRank: sql<
        number | null
      >`case when ${myWeek} >= 1 then 1 + (select count(*) from "totals" as "others" where "others"."week" > ${myWeek}) end`,
    })
    .from(users)
    .leftJoin(totals, eq(totals.userId, users.id))
    .where(eq(users.id, userId))
    .limit(1);
}

// ---- タイムライン・獲得履歴 ----

/**
 * 台帳の行がどのタスクの分か。progress を左結合して読む（出会いの行と、進捗のない修正では null）。
 * db.batch に入れても progress や tasks の列と取り違えないよう、別名にする（selectActiveTasks の注意を参照）
 */
const entryTaskId = sql<string | null>`${progress.taskId}`.as("entry_task_id");

/**
 * タイムライン。全員の有効な獲得（タスク完了と出会い）を新しい順に 1 ページ分（判定用に 1 件多く読む）。
 * 台帳と users の両方の id を選ぶので、db.batch には入れない（selectActiveTasks の注意を参照）
 */
export function selectTimeline(db: Db, cursor: Cursor | undefined) {
  return db
    .select({
      id: pointEntries.id,
      user: publicUserColumns,
      // isValidGrant で絞っているので task か encounter だけが入る。応答のスキーマ（GRANT_REASONS）でも確かめる
      reason: pointEntries.reason,
      taskId: entryTaskId,
      taskTitle: pointEntries.taskTitle,
      points: pointEntries.points,
      createdAt: pointEntries.createdAt,
    })
    .from(pointEntries)
    .innerJoin(users, eq(users.id, pointEntries.userId))
    .leftJoin(progress, eq(progress.id, pointEntries.progressId))
    .where(and(isValidGrant(db), afterCursor(cursor)))
    .orderBy(...newestFirst)
    .limit(POINT_PAGE_SIZE + 1);
}

/** ほかの人に見せる獲得履歴。有効な獲得（タスク完了と出会い）だけ */
export function selectPublicHistory(db: Db, userId: string, cursor: Cursor | undefined) {
  return db
    .select({
      id: pointEntries.id,
      // isValidGrant で絞っているので task か encounter だけが入る。応答のスキーマ（GRANT_REASONS）でも確かめる
      reason: pointEntries.reason,
      taskId: entryTaskId,
      taskTitle: pointEntries.taskTitle,
      points: pointEntries.points,
      createdAt: pointEntries.createdAt,
    })
    .from(pointEntries)
    .leftJoin(progress, eq(progress.id, pointEntries.progressId))
    .where(and(eq(pointEntries.userId, userId), isValidGrant(db), afterCursor(cursor)))
    .orderBy(...newestFirst)
    .limit(POINT_PAGE_SIZE + 1);
}

/**
 * 本人に見せる獲得履歴。取り消しの行や取り消された付与も含め、見分けられる項目を付ける。
 * reversedReason は取り消しの行だけに入れる、取り消した付与の理由。取り消しの行は元の付与の encounter_id か progress_id を
 * 写している（CHECK でどちらか一方だけ）ので、元の行を引かずに encounter_id の有無で決める。
 * /api/me/summary では db.batch に入れるので、ほかの列と名前が重ならない別名を付ける（selectActiveTasks の注意を参照）
 */
export function selectMyHistory(db: Db, userId: string, cursor: Cursor | undefined) {
  return db
    .select({
      id: pointEntries.id,
      reason: pointEntries.reason,
      taskId: entryTaskId,
      taskTitle: pointEntries.taskTitle,
      points: pointEntries.points,
      createdAt: pointEntries.createdAt,
      reversed: exists(reversalExists(db)).mapWith(Boolean),
      reversesEntryId: pointEntries.reversesEntryId,
      reversedReason: sql<
        "task" | "encounter" | null
      >`case when ${pointEntries.reason} = 'reversal' then (case when ${pointEntries.encounterId} is not null then 'encounter' else 'task' end) end`.as(
        "reversed_reason",
      ),
    })
    .from(pointEntries)
    .leftJoin(progress, eq(progress.id, pointEntries.progressId))
    .where(and(eq(pointEntries.userId, userId), afterCursor(cursor)))
    .orderBy(...newestFirst)
    .limit(POINT_PAGE_SIZE + 1);
}

// ---- 取り組み中のタスク ----

/** 本人が参加中・承認待ちのタスク。新しく参加した順 */
export function selectActiveTasks(db: Db, userId: string) {
  return (
    db
      .select({
        progressId: progress.id,
        status: progress.status,
        joinedAt: progress.createdAt,
        // D1 の batch では、結果を列名をキーにしたオブジェクトで受け取るので、同じ名前の列があると
        // drizzle が値を取り違える。progress と tasks の両方にある id・status は別名にする
        task: {
          id: sql<string>`${tasks.id}`.as("task_id"),
          title: tasks.title,
          type: tasks.type,
          rewardPoints: tasks.rewardPoints,
          status: sql<TaskStatus>`${tasks.status}`.as("task_status"),
        },
      })
      .from(progress)
      .innerJoin(tasks, eq(tasks.id, progress.taskId))
      // 状態の条件は索引 progress_user_active_created_at_id_idx の WHERE と同じ文字列で書く。
      // inArray だと値が ? のバインドになり、SQLite が部分索引を使えると判断できないため
      .where(
        and(eq(progress.userId, userId), sql`${progress.status} in ('in_progress', 'submitted')`),
      )
      .orderBy(desc(progress.createdAt), desc(progress.id))
  );
}
