import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  POINT_ENTRY_REASONS,
  PROGRESS_RELEASED_REASONS,
  PROGRESS_STATUSES,
  TASK_STATUSES,
  TASK_TYPES,
} from "@app/shared";

/** CHECK に埋める文字列の一覧を作る。sql`` に配列をそのまま入れると ? になるため */
const sqlStringList = (values: readonly string[]) =>
  sql.raw(values.map((v) => `'${v}'`).join(", "));

/** ログインしたことのある人。全員がメンバーで、一部の人だけ運営の権限も持つ */
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  /** GitHub の数値 ID。ユーザー名は変えられるので、本人の特定にはこちらを使う */
  githubId: integer("github_id").notNull().unique(),
  /** GitHub のユーザー名（github.com/◯◯ の部分）。ログインのたびに最新の値で上書きする */
  githubUsername: text("github_username").notNull(),
  /** GitHub のプロフィールの表示名（Name 欄）。設定していない人は null */
  name: text("name"),
  avatarUrl: text("avatar_url"),
  /** 運営かどうか。運営でもメンバーとして普通にタスクに取り組める */
  isAdmin: integer("is_admin", { mode: "boolean" }).notNull().default(false),
  /**
   * 運営が無効にした日時（ISO 8601, UTC）。有効な人は null。
   * 無効な人はログインできず、持っているセッションも使えない（auth/session.ts の loadUser）。
   * 獲得したポイント（台帳）や過去の参加の記録は残す
   */
  disabledAt: text("disabled_at"),
  /** ISO 8601, UTC */
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * ログイン中のセッション。ログアウトすると消える。
 * 期限切れのものは使えなくなり、行そのものは次に誰かがログインしたときにまとめて消す。
 */
export const sessions = sqliteTable("sessions", {
  /** Cookie に入れた値の SHA-256。DB が漏れても Cookie の値は復元できない */
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** 期限（UNIX 秒） */
  expiresAt: integer("expires_at").notNull(),
  createdAt: text("created_at").notNull(),
});

/** 運営が作成するタスク。作成者が削除されてもタスクは残す */
export const tasks = sqliteTable(
  "tasks",
  {
    /** UUID。作成時にサーバー側で発行する */
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    description: text("description").notNull(),
    rewardPoints: integer("reward_points").notNull(),
    /** ISO 8601, UTC（ミリ秒付き）。初回は作成日時と更新日時を同じ値にする */
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    /** 作成時はログイン中の運営の ID を設定する。ユーザー削除後だけ null になる */
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("open"),
    /** null は定員なし */
    capacity: integer("capacity"),
    /** 募集を締め切る予定の日時（ISO 8601, UTC、ミリ秒付き）。null は無期限 */
    closesAt: text("closes_at"),
    /**
     * タスクの種類。作成後は変えない。
     * 既定値の contribution は、種類を足す前からある行のため。作成 API は必ず type を指定する
     */
    type: text("type", { enum: TASK_TYPES }).notNull().default("contribution"),
  },
  (table) => [
    check("tasks_title_length", sql`length(${table.title}) between 1 and 50`),
    check("tasks_description_length", sql`length(${table.description}) between 1 and 3000`),
    check(
      "tasks_reward_points_range",
      sql`typeof(${table.rewardPoints}) = 'integer' and ${table.rewardPoints} between 1 and 10000`,
    ),
    check("tasks_status_values", sql`${table.status} in (${sqlStringList(TASK_STATUSES)})`),
    check(
      "tasks_capacity_range",
      sql`${table.capacity} is null or (typeof(${table.capacity}) = 'integer' and ${table.capacity} between 1 and 500)`,
    ),
    check("tasks_type_values", sql`${table.type} in (${sqlStringList(TASK_TYPES)})`),
    // 成長タスクは常時解放なので、定員と締め切りを持たせない
    check(
      "tasks_growth_unlimited",
      sql`${table.type} != 'growth' or (${table.capacity} is null and ${table.closesAt} is null)`,
    ),
    // 締め切りの判定は文字列の大小で比べるので、zod（ミリ秒付きの UTC、末尾 Z）と同じ
    // YYYY-MM-DDTHH:MM:SS.sssZ の形だけを入れる。CHECK は形だけを見て、暦としての正しさ（月 13 など）と
    // 年の範囲（2000〜9999）は zod だけが見る。
    // BLOB（どの文字列よりも大きく比べられ、締め切りが来ない扱いになる）を断るため typeof を、
    // NUL を含む値（length は NUL の手前までしか数えない）を断るため、バイト数で長さを確かめる。
    // D1 は GLOB のパターンを 50 バイトまでに制限している（1 つにまとめると 92 バイトで「pattern too complex」になる）ので、
    // 位置で 3 つに分けて、それぞれを固定桁の GLOB で確かめる。GLOB の . は任意の 1 文字ではなく文字そのもの
    check(
      "tasks_closes_at_format",
      sql`${table.closesAt} is null or (typeof(${table.closesAt}) = 'text' and length(cast(${table.closesAt} as blob)) = 24 and substr(${table.closesAt}, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' and substr(${table.closesAt}, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' and substr(${table.closesAt}, 20) GLOB '.[0-9][0-9][0-9]Z')`,
    ),
  ],
);

/**
 * 参加ごとの記録。参加の状態だけを持ち、ポイントは point_entries に記録する。
 * 辞退・非承認後も履歴を残し、再参加時は新しい行を作る。
 * 参加の記録が消えないよう、タスクと参加者は進捗が残っている間は削除できない（restrict）。
 */
export const progress = sqliteTable(
  "progress",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "restrict" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: text("status", { enum: PROGRESS_STATUSES }).notNull().default("in_progress"),
    /** 本人による辞退か、運営による非承認か */
    releasedReason: text("released_reason", { enum: PROGRESS_RELEASED_REASONS }),
    /** 参加した日時（ISO 8601, UTC、ミリ秒付き）。初回は更新日時と同じ値にする */
    createdAt: text("created_at").notNull(),
    /** ISO 8601, UTC（ミリ秒付き）。辞退・非承認・承認の日時としても使う */
    updatedAt: text("updated_at").notNull(),
    /**
     * 運営が非承認・「参加から外す」で書いた、外された本人に伝える理由（#65）。整え方と上限は @app/shared の adminRejectBodySchema。
     * 運営に外された行（released・admin）だけが持てる。書かなかったとき・無効化で外れたとき・本人の辞退では null。あとから変えない。
     * ADD COLUMN で足したので、DB の列の並びでは created_at・updated_at のあとになる（ここもそれに合わせている）
     */
    releasedNote: text("released_note"),
    /**
     * 判定の依頼の運営向け Discord 通知を送る権利を取った日時（ISO 8601, UTC、ミリ秒付き）。まだなら null。
     * 同じ人・同じタスクの通知を間引くのに使う（src/tasks/review-notify.ts）。送信に失敗しても戻さない
     * これも ADD COLUMN で足した（0009）ので、released_note のあとに置く
     */
    submitNotifiedAt: text("submit_notified_at"),
  },
  (table) => [
    uniqueIndex("progress_active_task_user_unique")
      .on(table.taskId, table.userId)
      .where(sql`${table.status} != 'released'`),
    // タスクの削除と有効な付与の判定では、外れた行も含めてタスクごとに探す。上の索引は released を除くので使えない
    index("progress_task_id_idx").on(table.taskId),
    // マイページの「取り組み中のタスク」（本人の参加中・承認待ちを新しい順）に使う。
    // 外れた・完了の行は読まないので、その 2 つの状態だけを対象にして索引を小さくする
    index("progress_user_active_created_at_id_idx")
      .on(table.userId, table.createdAt, table.id)
      .where(sql`${table.status} in ('in_progress', 'submitted')`),
    // 運営に外された参加の知らせ（マイページの「運営に取り消された参加」）に使う。本人の、外されてから 30 日以内の行を探す
    index("progress_user_admin_released_idx")
      .on(table.userId, table.updatedAt)
      .where(sql`${table.status} = 'released' and ${table.releasedReason} = 'admin'`),
    // 理由は運営に外された行だけが持つ。上限の 200 は @app/shared の RELEASED_NOTE_MAX と同じ（sql に数値を埋めると ? になるので、数字で書く）
    check(
      "progress_released_note",
      sql`${table.releasedNote} is null or (${table.status} = 'released' and ${table.releasedReason} = 'admin' and length(${table.releasedNote}) between 1 and 200)`,
    ),
    check("progress_status_values", sql`${table.status} in (${sqlStringList(PROGRESS_STATUSES)})`),
    check(
      "progress_released_reason",
      sql`(${table.status} = 'released' and ${table.releasedReason} is not null and ${table.releasedReason} in (${sqlStringList(PROGRESS_RELEASED_REASONS)})) or (${table.status} != 'released' and ${table.releasedReason} is null)`,
    ),
  ],
);

/**
 * ポイントの台帳。合計・獲得履歴・ランキング・タイムラインはすべてここから毎回集計する。
 * 行は消さず、書き換えない。承認の取り消しは、元の付与の符号を反転したマイナスの行を足す。
 * 記録が消えないよう、参照先のユーザー・進捗・付与の行は削除できない（restrict）。
 */
export const pointEntries = sqliteTable(
  "point_entries",
  {
    id: text("id").primaryKey(),
    /** 誰のポイントか */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** 点数。取り消しはマイナス */
    points: integer("points").notNull(),
    reason: text("reason", { enum: POINT_ENTRY_REASONS }).notNull(),
    /** どの進捗の分か。adjustment では null になりうる */
    progressId: text("progress_id").references(() => progress.id, { onDelete: "restrict" }),
    /** 取り消した付与の行の ID。reversal の行だけが持つ */
    reversesEntryId: text("reverses_entry_id").references((): AnySQLiteColumn => pointEntries.id, {
      onDelete: "restrict",
    }),
    /**
     * 付与した時点のタスク名。あとでタスク名を編集しても履歴の表示を変えないために残す。
     * adjustment はタスクに結び付かないことがあるので、そのときは空文字を入れる（NULL にすると表示側の分岐が増えるため）
     */
    taskTitle: text("task_title").notNull(),
    /**
     * 同じ操作の二重記録を防ぐ鍵。付与は grant:<進捗の ID>:<その進捗で何回目の付与か>、
     * 取り消しは reverse:<取り消す付与の行の ID>
     */
    dedupeKey: text("dedupe_key").notNull(),
    /** 操作した運営。リクエストの本文ではなく、ログイン中の運営から入れる。その人が削除されたら null */
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    /** 付与・取り消しの日時（ISO 8601, UTC、ミリ秒付き） */
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("point_entries_dedupe_key_unique").on(table.dedupeKey),
    // 1 つの付与は 1 回しか取り消せない。付与の行は NULL なので、SQLite では何行あってもよい
    uniqueIndex("point_entries_reverses_entry_id_unique").on(table.reversesEntryId),
    // タイムライン（新しい順）と週ごとの集計に使う。続きは created_at と id のカーソルで取るので id も含める
    index("point_entries_created_at_id_idx").on(table.createdAt, table.id),
    // その人の合計・獲得履歴に使う。履歴も created_at と id のカーソルで取る
    index("point_entries_user_id_created_at_id_idx").on(table.userId, table.createdAt, table.id),
    // タスクを削除できるか（台帳に記録があるか）の判定に使う
    index("point_entries_progress_id_idx").on(table.progressId),
    check(
      "point_entries_reason_values",
      sql`${table.reason} in (${sqlStringList(POINT_ENTRY_REASONS)})`,
    ),
    check("point_entries_points_integer", sql`typeof(${table.points}) = 'integer'`),
    // 理由ごとの決まり。行をまたぐ条件（元の付与と同じ人・同じ進捗か）は書けないので、API 側で元の行から値を引く
    check(
      "point_entries_reason_fields",
      sql`(${table.reason} = 'task' and ${table.points} >= 1 and ${table.progressId} is not null and ${table.reversesEntryId} is null) or (${table.reason} = 'reversal' and ${table.points} <= -1 and ${table.progressId} is not null and ${table.reversesEntryId} is not null) or (${table.reason} = 'adjustment' and ${table.points} != 0 and ${table.reversesEntryId} is null)`,
    ),
    // タスクに結び付く行は、表示するタスク名を必ず持つ
    check(
      "point_entries_task_title",
      sql`${table.reason} = 'adjustment' or length(${table.taskTitle}) >= 1`,
    ),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type ProgressRow = typeof progress.$inferSelect;
export type PointEntryRow = typeof pointEntries.$inferSelect;
