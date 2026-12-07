import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * 画面・API・DB がつながっているかを確かめるためだけのテーブル。
 * アプリの機能には使わない。本物のテーブルができたら消してよい。
 */
export const healthChecks = sqliteTable("health_checks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  /** 確認時刻（ISO 8601, UTC） */
  checkedAt: text("checked_at").notNull(),
});
