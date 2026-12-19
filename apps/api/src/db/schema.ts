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
  DEVICE_LABEL_MAX,
  DEVICE_STATUSES,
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
    check("progress_status_values", sql`${table.status} in (${sqlStringList(PROGRESS_STATUSES)})`),
    check(
      "progress_released_reason",
      sql`(${table.status} = 'released' and ${table.releasedReason} is not null and ${table.releasedReason} in (${sqlStringList(PROGRESS_RELEASED_REASONS)})) or (${table.status} != 'released' and ${table.releasedReason} is null)`,
    ),
  ],
);

/**
 * 名札デバイス。1 台につき 1 行で、行は消さない（無効にするだけ）。
 * 鍵はハッシュだけを持つ。持ち主は今の 1 人だけで、貸し回しの履歴は持たない（docs/encounter-design.html の「DB」）
 */
export const devices = sqliteTable(
  "devices",
  {
    /** UUID。サーバーが作る */
    id: text("id").primaryKey(),
    /** 運営が見分けるための名前（例: StickC 1 号機） */
    label: text("label").notNull(),
    /** 電波で名乗る ID。小文字の 16 進 12 文字の乱数で、サーバーが作る */
    beaconId: text("beacon_id").notNull().unique(),
    /** 鍵の SHA-256（16 進）。鍵は 256 ビットの乱数なので、ハッシュから元の鍵は探せない。鍵そのものは保存しない */
    apiKeyHash: text("api_key_hash").notNull().unique(),
    /** 今の持ち主。割り当てていなければ null。1 人が持てるのは 1 台まで（下の部分一意索引） */
    userId: text("user_id").references(() => users.id, { onDelete: "restrict" }),
    status: text("status", { enum: DEVICE_STATUSES }).notNull(),
    /** ISO 8601, UTC（ミリ秒付き） */
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    // 1 人 1 台。持ち主のいないデバイスは何台あってもよいので、空でない行だけを対象にする
    uniqueIndex("devices_user_id_unique")
      .on(table.userId)
      .where(sql`${table.userId} is not null`),
    check(
      "devices_label_length",
      sql`length(${table.label}) between 1 and ${sql.raw(String(DEVICE_LABEL_MAX))}`,
    ),
    // GLOB は大文字と小文字を分けるので、小文字の 16 進以外が 1 文字でもあれば当たる
    check(
      "devices_beacon_id_format",
      sql`length(${table.beaconId}) = 12 and ${table.beaconId} not glob '*[^0-9a-f]*'`,
    ),
    check("devices_status_values", sql`${table.status} in (${sqlStringList(DEVICE_STATUSES)})`),
  ],
);

/**
 * デバイスが記録した出会い。「会った」2 人 1 組につき 1 行（3 人なら組ごとに 3 行）。
 * 行は消さず、取り消しは cancelled_at を入れる。ポイントは運営が付与したときに point_entries に入る。
 * 状態は granted_at と cancelled_at から決まる（両方空 = 未付与、granted_at だけ = 付与済み、cancelled_at あり = 取り消し済み）
 */
export const encounters = sqliteTable(
  "encounters",
  {
    /** UUID */
    id: text("id").primaryKey(),
    /** 2 人のうち、ID が文字の順で先の人。A と B、B と A を同じ組として扱うために順番を決めて入れる */
    userLowId: text("user_low_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** 2 人のうち、ID が文字の順で後の人 */
    userHighId: text("user_high_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    /** 会った日（日本時間、2026-12-19 の形）。met_at に 9 時間を足した日付で、サーバーのコードで作る */
    metOn: text("met_on").notNull(),
    /** 会った日時（ISO 8601, UTC、ミリ秒付き）。受け取った日時から「何秒前」を引いたもの */
    metAt: text("met_at").notNull(),
    /** サーバーが受け取った日時 */
    receivedAt: text("received_at").notNull(),
    /** 送ってきたデバイス */
    observerDeviceId: text("observer_device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "restrict" }),
    /** 相手のデバイス */
    peerDeviceId: text("peer_device_id")
      .notNull()
      .references(() => devices.id, { onDelete: "restrict" }),
    /** 判定したときの電波の強さ。調整とおかしな記録の確認に使う */
    rssi: integer("rssi"),
    /** 近くにいた秒数 */
    durationSec: integer("duration_sec"),
    /** ポイントを付けた日時。まだなら null */
    grantedAt: text("granted_at"),
    /** ボタンを押した運営。その人が削除されたら null */
    grantedBy: text("granted_by").references(() => users.id, { onDelete: "set null" }),
    /** 取り消した日時。取り消していなければ null */
    cancelledAt: text("cancelled_at"),
    /** 取り消した運営。その人が削除されたら null */
    cancelledBy: text("cancelled_by").references(() => users.id, { onDelete: "set null" }),
  },
  (table) => [
    // 同じ日の同じ 2 人は 1 行まで。取り消した行は数えないので、取り消したあとは記録し直せる
    uniqueIndex("encounters_pair_day_unique")
      .on(table.userLowId, table.userHighId, table.metOn)
      .where(sql`${table.cancelledAt} is null`),
    // 運営の一覧（新しい順）に使う。続きは met_at と id のカーソルで取るので id も含める
    index("encounters_met_at_id_idx").on(table.metAt, table.id),
    // 未付与の件数と、付与の対象を読むのに使う。問い合わせの条件は、この WHERE と同じ文字列で書く
    // （値をバインドすると、SQLite が部分索引を使えると判断できないため）
    index("encounters_pending_idx")
      .on(table.id)
      .where(sql`${table.grantedAt} is null and ${table.cancelledAt} is null`),
    // 自分自身との出会いと、順番が逆の行を防ぐ
    check("encounters_user_order", sql`${table.userLowId} < ${table.userHighId}`),
    // 「両方空」か「日時がある」のどちらか。_by が空で日時があるのは、操作した運営が消えたときだけ（set null）
    check(
      "encounters_granted_pair",
      sql`${table.grantedAt} is not null or ${table.grantedBy} is null`,
    ),
    check(
      "encounters_cancelled_pair",
      sql`${table.cancelledAt} is not null or ${table.cancelledBy} is null`,
    ),
  ],
);

/**
 * ポイントの台帳。合計・獲得履歴・ランキング・タイムラインはすべてここから毎回集計する。
 * 行は消さず、書き換えない。承認や出会いの付与の取り消しは、元の付与の符号を反転したマイナスの行を足す。
 * 記録が消えないよう、参照先のユーザー・進捗・出会い・付与の行は削除できない（restrict）。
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
    /** どの進捗の分か。task と、タスクの付与の取り消しだけが持つ。adjustment では null になりうる */
    progressId: text("progress_id").references(() => progress.id, { onDelete: "restrict" }),
    /** どの出会いの分か。encounter と、出会いの付与の取り消しだけが持つ */
    encounterId: text("encounter_id").references(() => encounters.id, { onDelete: "restrict" }),
    /** 取り消した付与の行の ID。reversal の行だけが持つ */
    reversesEntryId: text("reverses_entry_id").references((): AnySQLiteColumn => pointEntries.id, {
      onDelete: "restrict",
    }),
    /**
     * 付与した時点のタスク名。あとでタスク名を編集しても履歴の表示を変えないために残す。
     * 出会いの付与では「◯◯ さんと会った」（◯◯ は付与した時点の相手の表示名）。
     * adjustment はタスクに結び付かないことがあるので、そのときは空文字を入れる（NULL にすると表示側の分岐が増えるため）
     */
    taskTitle: text("task_title").notNull(),
    /**
     * 同じ操作の二重記録を防ぐ鍵。タスクの付与は grant:<進捗の ID>:<その進捗で何回目の付与か>、
     * 出会いの付与は encounter:<出会いの ID>:<ユーザーの ID>、取り消しは reverse:<取り消す付与の行の ID>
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
    // 出会いの取り消しで、その出会いの付与の行を探すのに使う
    index("point_entries_encounter_id_idx").on(table.encounterId),
    check(
      "point_entries_reason_values",
      sql`${table.reason} in (${sqlStringList(POINT_ENTRY_REASONS)})`,
    ),
    check("point_entries_points_integer", sql`typeof(${table.points}) = 'integer'`),
    // 理由ごとの決まり。行をまたぐ条件（元の付与と同じ人・同じ進捗か・同じ出会いか）は書けないので、
    // 取り消しの行は API が元の行から値を写して作る。取り消しは、取り消す付与と同じ側（進捗か出会いのどちらか片方）だけを持つ
    check(
      "point_entries_reason_fields",
      sql`(${table.reason} = 'task' and ${table.points} >= 1 and ${table.progressId} is not null and ${table.encounterId} is null and ${table.reversesEntryId} is null) or (${table.reason} = 'encounter' and ${table.points} >= 1 and ${table.progressId} is null and ${table.encounterId} is not null and ${table.reversesEntryId} is null) or (${table.reason} = 'reversal' and ${table.points} <= -1 and ((${table.progressId} is not null and ${table.encounterId} is null) or (${table.progressId} is null and ${table.encounterId} is not null)) and ${table.reversesEntryId} is not null) or (${table.reason} = 'adjustment' and ${table.points} != 0 and ${table.encounterId} is null and ${table.reversesEntryId} is null)`,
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
export type DeviceRow = typeof devices.$inferSelect;
export type EncounterRow = typeof encounters.$inferSelect;
