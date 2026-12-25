import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import {
  DEVICE_LABEL_MAX,
  DEVICE_STATUSES,
  NOTIFICATION_KINDS,
  POINT_ENTRY_REASONS,
  PROGRESS_RELEASED_REASONS,
  PROGRESS_STATUSES,
  SUBMISSION_IMAGE_MAX_BYTES,
  SUBMISSION_IMAGE_TYPES,
  SUBMISSION_IMAGES_MAX,
  SUBMISSION_METHODS,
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
  /**
   * この通し番号（notifications.seq）までの通知は既読として扱う（#61）。
   * 初めてログインしたときに、その時点の最大の seq を入れる（入る前の全員向けの通知は既読の扱い）。
   * 「すべて既読にする」で、その時点の最大の seq まで進める。応答には出さない
   */
  notificationsReadSeq: integer("notifications_read_seq").notNull().default(0),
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
    /**
     * 提出と判定の方式（#75）。作成後は変えない。成長タスクだけが discord 以外を持てる。
     * 既定値の discord は、方式を足す前からある行のため。ADD COLUMN で足した（0012）ので、最後の列に置く
     */
    submissionMethod: text("submission_method", { enum: SUBMISSION_METHODS })
      .notNull()
      .default("discord"),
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
    // quiz は作成 API がまだ受け付けないが、CHECK には先に入れておく（あとから CHECK を変えると tasks の作り直しになるため）
    check(
      "tasks_submission_method_values",
      sql`${table.submissionMethod} in (${sqlStringList(SUBMISSION_METHODS)})`,
    ),
    check(
      "tasks_submission_method_growth",
      sql`${table.type} = 'growth' or ${table.submissionMethod} = 'discord'`,
    ),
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
     * これも ADD COLUMN で足した（0010）ので、released_note のあとに置く
     */
    submitNotifiedAt: text("submit_notified_at"),
    /**
     * 運営が判定の依頼を最後に差し戻した日時（ISO 8601, UTC、ミリ秒付き）と、本人に伝える直してほしい点（#78）。
     * 差し戻したことがなければ両方 null。もう一度差し戻すと上書きする。依頼し直しても消さない
     * （本人に見せるのは参加中のあいだだけ。取り下げたときに、もう一度読めるようにするため）。
     * これも ADD COLUMN で足した（0013）
     */
    returnedAt: text("returned_at"),
    returnedNote: text("returned_note"),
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
    // 差し戻しの日時と理由は、必ず組で持つ。上限の 200 は released_note と同じ
    check(
      "progress_returned_note",
      sql`(${table.returnedAt} is null and ${table.returnedNote} is null) or (${table.returnedAt} is not null and ${table.returnedNote} is not null and length(${table.returnedNote}) between 1 and 200)`,
    ),
    check("progress_status_values", sql`${table.status} in (${sqlStringList(PROGRESS_STATUSES)})`),
    check(
      "progress_released_reason",
      sql`(${table.status} = 'released' and ${table.releasedReason} is not null and ${table.releasedReason} in (${sqlStringList(PROGRESS_RELEASED_REASONS)})) or (${table.status} != 'released' and ${table.releasedReason} is null)`,
    ),
  ],
);

/**
 * サイトで提出した内容（#75）。参加（progress）1 行につき多くても 1 つ。
 * 本人の取り下げ・承認・承認の取り消しでは残し、辞退・非承認・無効化で外すときは同じ batch で消す。
 * タスクの削除で進捗が消えたら、一緒に消える（cascade）
 */
export const submissions = sqliteTable(
  "submissions",
  {
    progressId: text("progress_id")
      .primaryKey()
      .references(() => progress.id, { onDelete: "cascade" }),
    /** Markdown のテキスト。上限の 3000 は @app/shared の SUBMISSION_BODY_MAX と同じ */
    body: text("body").notNull(),
    /** 内容を書くたびに 1 増やす版。運営の承認で「見ていた版」と比べる */
    revision: integer("revision").notNull().default(1),
    /** 最初に出した日時（ISO 8601, UTC、ミリ秒付き）。出し直しでも変えない */
    createdAt: text("created_at").notNull(),
    /** 最後に内容を書いた日時 */
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check("submissions_body_length", sql`length(${table.body}) between 1 and 3000`),
    check(
      "submissions_revision_positive",
      sql`typeof(${table.revision}) = 'integer' and ${table.revision} >= 1`,
    ),
  ],
);

/**
 * 提出物に添付した画像（#75 の PR 2）。中身は R2（SUBMISSION_IMAGES）の submissions/<progress_id>/<id> に置き、ここには見出しだけを持つ。
 * 外部キーは submissions ではなく progress に向ける。判定の依頼では、画像の行を本文（submissions の行）より先に書くため
 * （同じ batch で、状態を変えたあとに本文を書く順にしている。src/tasks/submission-images.ts）。
 * 進捗の削除（タスクの削除）では一緒に消えるが、R2 のオブジェクトを消すために、削除の前に DELETE … RETURNING で読んでから消す
 */
export const submissionImages = sqliteTable(
  "submission_images",
  {
    /** UUID。サーバーが作る。R2 のキーにも使う */
    id: text("id").primaryKey(),
    progressId: text("progress_id")
      .notNull()
      .references(() => progress.id, { onDelete: "cascade" }),
    /** 並びの順（0 から）。上限の 3 枚は @app/shared の SUBMISSION_IMAGES_MAX と同じ */
    position: integer("position").notNull(),
    /** 先頭のバイトで見分けた種類。読み出しの応答の Content-Type にする */
    contentType: text("content_type", { enum: SUBMISSION_IMAGE_TYPES }).notNull(),
    byteSize: integer("byte_size").notNull(),
    /** ISO 8601, UTC（ミリ秒付き） */
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("submission_images_progress_position_unique").on(table.progressId, table.position),
    check(
      "submission_images_position_range",
      sql`typeof(${table.position}) = 'integer' and ${table.position} between 0 and ${sql.raw(String(SUBMISSION_IMAGES_MAX - 1))}`,
    ),
    check(
      "submission_images_content_type_values",
      sql`${table.contentType} in (${sqlStringList(SUBMISSION_IMAGE_TYPES)})`,
    ),
    check(
      "submission_images_byte_size_range",
      sql`typeof(${table.byteSize}) = 'integer' and ${table.byteSize} between 1 and ${sql.raw(String(SUBMISSION_IMAGE_MAX_BYTES))}`,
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
 * クイズの問題（#75）。提出のしかたがクイズのタスク 1 つにつき 1 行で、タスクと同じ batch で作る。
 * 問題は 1 つの JSON にまとめる（問題ごとに問い合わせる場面がなく、編集は全体の置き換えになるため）。
 * 中身の形（1〜10 問、選択肢 2〜4 個、正解の番号）は、書くときと読むときに @app/shared の quizQuestionsSchema で確かめる。
 * タスクを消すと一緒に消える（cascade）
 */
export const quizzes = sqliteTable(
  "quizzes",
  {
    taskId: text("task_id")
      .primaryKey()
      .references(() => tasks.id, { onDelete: "cascade" }),
    /** [{ prompt, choices: string[], answerIndex }] の JSON。正解を含むので、メンバー向けの応答にそのまま出さない */
    questions: text("questions").notNull(),
    /** 問題を書くたびに 1 増やす版。回答は採点に使った版と同じときだけ記録する（編集と競ったときに古い問題で合格させない） */
    revision: integer("revision").notNull().default(1),
    /** 最後に問題を書いた日時（ISO 8601, UTC、ミリ秒付き） */
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    // 上限の 10 は @app/shared の QUIZ_QUESTIONS_MAX と同じ（sql に数値を埋めると ? になるので、数字で書く）
    check(
      "quizzes_questions_json",
      sql`json_valid(${table.questions}) and json_type(${table.questions}) = 'array' and json_array_length(${table.questions}) between 1 and 10`,
    ),
    check(
      "quizzes_revision_positive",
      sql`typeof(${table.revision}) = 'integer' and ${table.revision} >= 1`,
    ),
  ],
);
export type QuizRow = typeof quizzes.$inferSelect;

/**
 * クイズの回答の記録（#75）。回答 1 回につき 1 行で、合格・不合格の両方を残す（再挑戦に制限はない）。
 * 選んだ答えそのものは残さない。進捗が消えたら一緒に消える（cascade）。外す・辞退では消さない
 */
export const quizAttempts = sqliteTable(
  "quiz_attempts",
  {
    /** UUID。回答の要求ごとにサーバーが作り、同じ batch の付与の条件（この要求の記録があるか）に使う */
    id: text("id").primaryKey(),
    progressId: text("progress_id")
      .notNull()
      .references(() => progress.id, { onDelete: "cascade" }),
    /** 採点に使った問題の版（quizzes.revision） */
    quizRevision: integer("quiz_revision").notNull(),
    questionCount: integer("question_count").notNull(),
    correctCount: integer("correct_count").notNull(),
    /** 全問正解か */
    passed: integer("passed", { mode: "boolean" }).notNull(),
    /** 回答した日時（ISO 8601, UTC、ミリ秒付き） */
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    // 運営の参加者の画面で、進捗ごとの回答の回数を数えるのに使う
    index("quiz_attempts_progress_id_idx").on(table.progressId),
    check(
      "quiz_attempts_counts",
      sql`typeof(${table.questionCount}) = 'integer' and typeof(${table.correctCount}) = 'integer' and ${table.questionCount} between 1 and 10 and ${table.correctCount} between 0 and ${table.questionCount}`,
    ),
    // 合格は全問正解のときだけ
    check(
      "quiz_attempts_passed",
      sql`${table.passed} = (${table.correctCount} = ${table.questionCount})`,
    ),
  ],
);
export type QuizAttemptRow = typeof quizAttempts.$inferSelect;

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

/**
 * ベルに入る通知（#61）。運営が手で書くお知らせ（announcement）と、自動で作る 8 種類
 * （タスクの 6 種類と、出会いの付与 encounter_granted、運営になった admin_granted）。
 * 並び・続きのカーソル・既読の境界には、作られた順の通し番号 seq を使う（日時は表示にだけ使う）。
 * AUTOINCREMENT にするのは、いちばん新しい行を消したあとに同じ番号が使い回され、
 * 「その番号まで既読」の人に新しい通知が既読に見えるのを防ぐため。
 * INSERT … SELECT では seq に null を渡す（SQLite が次の番号を振る）。
 * 列の並びは INSERT … SELECT の select の並びと同じにする（drizzle の決まり。notifications/statements.ts）
 */
export const notifications = sqliteTable(
  "notifications",
  {
    seq: integer("seq").primaryKey({ autoIncrement: true }),
    /** UUID。サーバーで作る。URL と API の ID はこちら */
    id: text("id").notNull(),
    kind: text("kind", { enum: NOTIFICATION_KINDS }).notNull(),
    /** 宛先。全員向けは null */
    recipientId: text("recipient_id").references(() => users.id, { onDelete: "cascade" }),
    /** どのタスクの通知か。announcement・encounter_granted・admin_granted は null。タスクを消すと通知も消える */
    taskId: text("task_id").references(() => tasks.id, { onDelete: "cascade" }),
    /**
     * announcement はお知らせのタイトル。encounter_granted は、付与した時点の相手の表示名の写し（50 文字を超える名前は切る。encounters/grant.ts）。
     * admin_granted は固定の文（notifications/statements.ts）。それ以外は、出来事の時点のタスク名の写し
     */
    title: text("title").notNull(),
    /** announcement の本文。ほかは null */
    body: text("body"),
    /** task_published は配点、approved・encounter_granted は付与した点数、reversed は差し引いた点数（台帳と同じくマイナス）。ほかは null */
    points: integer("points"),
    /** 操作した運営。メンバー向けの応答には出さない。その人が削除されたら null */
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    /** ISO 8601, UTC（ミリ秒付き）。表示にだけ使う */
    createdAt: text("created_at").notNull(),
    /** 作成時は created_at と同じ。お知らせの編集で進める */
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("notifications_id_unique").on(table.id),
    // 全員向け（recipient_id is null）と本人あての、それぞれの新しい順と未読の件数を範囲読みで取る
    index("notifications_recipient_seq_idx").on(table.recipientId, table.seq),
    // タスクの削除の cascade に使う
    index("notifications_task_id_idx").on(table.taskId),
    check(
      "notifications_kind_values",
      sql`${table.kind} in (${sqlStringList(NOTIFICATION_KINDS)})`,
    ),
    // kind ごとの決まり。points の比較は NULL だと CHECK を通ってしまうので、is not null を必ず付ける
    check(
      "notifications_kind_fields",
      sql`(${table.kind} = 'announcement' and ${table.recipientId} is null and ${table.taskId} is null and ${table.body} is not null and ${table.points} is null) or (${table.kind} = 'task_published' and ${table.recipientId} is null and ${table.taskId} is not null and ${table.body} is null and ${table.points} is not null and ${table.points} >= 1) or (${table.kind} = 'approved' and ${table.recipientId} is not null and ${table.taskId} is not null and ${table.body} is null and ${table.points} is not null and ${table.points} >= 1) or (${table.kind} = 'reversed' and ${table.recipientId} is not null and ${table.taskId} is not null and ${table.body} is null and ${table.points} is not null and ${table.points} <= -1) or (${table.kind} in ('rejected', 'removed', 'returned') and ${table.recipientId} is not null and ${table.taskId} is not null and ${table.body} is null and ${table.points} is null) or (${table.kind} = 'encounter_granted' and ${table.recipientId} is not null and ${table.taskId} is null and ${table.body} is null and ${table.points} is not null and ${table.points} >= 1) or (${table.kind} = 'admin_granted' and ${table.recipientId} is not null and ${table.taskId} is null and ${table.body} is null and ${table.points} is null)`,
    ),
    check("notifications_title_length", sql`length(${table.title}) between 1 and 50`),
    check(
      "notifications_body_length",
      sql`${table.body} is null or length(${table.body}) between 1 and 3000`,
    ),
    check(
      "notifications_points_integer",
      sql`${table.points} is null or typeof(${table.points}) = 'integer'`,
    ),
  ],
);

/**
 * 通知 1 件ごとの、利用者ごとの既読（#61）。
 * users.notifications_read_seq より後の通知は、ここに行があれば既読
 */
export const notificationReads = sqliteTable(
  "notification_reads",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** notifications.id（UUID のほう）。通知を消すと既読も消える */
    notificationId: text("notification_id")
      .notNull()
      .references(() => notifications.id, { onDelete: "cascade" }),
    /** 既読にした日時（ISO 8601, UTC、ミリ秒付き） */
    readAt: text("read_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.notificationId] }),
    // 通知の削除の cascade に使う
    index("notification_reads_notification_id_idx").on(table.notificationId),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type ProgressRow = typeof progress.$inferSelect;
export type SubmissionRow = typeof submissions.$inferSelect;
export type SubmissionImageRow = typeof submissionImages.$inferSelect;
export type PointEntryRow = typeof pointEntries.$inferSelect;
export type DeviceRow = typeof devices.$inferSelect;
export type EncounterRow = typeof encounters.$inferSelect;
export type NotificationRow = typeof notifications.$inferSelect;
