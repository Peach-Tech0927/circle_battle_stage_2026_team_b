import { sql } from "drizzle-orm";
import { check, integer, sqliteTable, text } from "drizzle-orm/sqlite-core";
import { TASK_STATUSES } from "@app/shared";

/** CHECK に埋める文字列の一覧を作る。sql`` に配列をそのまま入れると ? になるため */
const sqlStringList = (values: readonly string[]) =>
  sql.raw(values.map((v) => `'${v}'`).join(", "));

/**
 * 画面・API・DB がつながっているかを確かめるためだけのテーブル。
 * アプリの機能には使わない。本物のテーブルができたら消してよい。
 */
export const healthChecks = sqliteTable("health_checks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** 確認時刻（ISO 8601, UTC） */
  checkedAt: text("checked_at").notNull(),
});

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
  },
  (table) => [
    check("tasks_title_length", sql`length(${table.title}) between 1 and 50`),
    check("tasks_description_length", sql`length(${table.description}) between 1 and 3000`),
    check(
      "tasks_reward_points_range",
      sql`typeof(${table.rewardPoints}) = 'integer' and ${table.rewardPoints} between 1 and 10000`,
    ),
    check("tasks_status_values",sql`${table.status} in (${sqlStringList(TASK_STATUSES)})`,
),
    check(
      "tasks_capacity_range",
      sql`${table.capacity} is null or (typeof(${table.capacity}) = 'integer' and ${table.capacity} between 1 and 500)`,
    ),
  ],
);

export type UserRow = typeof users.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
