import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";

// 形式の違う closes_at の行がある DB に 0007_tasks_closes_at_check を流したときのテスト。
// 値を勝手に NULL や別の形に直さず、マイグレーションが失敗して何も変わらないことを確かめる。
// MIGRATION_DB はテストファイルごとに空から始まるので、正しい行で試す migration-0007.test.ts とはファイルを分けている

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

const all = async (sql: string) => (await db.prepare(sql).all()).results;

let index: number;
let tasksBefore: unknown[];
let progressBefore: unknown[];
let entriesBefore: unknown[];
let schemaBefore: unknown[];

const dumpSchema = () =>
  all(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name NOT IN ('d1_migrations', 'sqlite_sequence') AND tbl_name NOT LIKE '_cf_%' ORDER BY type, name",
  );

beforeAll(async () => {
  index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0007_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, is_admin, created_at, updated_at) VALUES ('u1', 1, 'member', 0, '${T}', '${T}')`,
    ),
    // t2 はミリ秒なし。zod を通らない値だが、0006 までの DB には入ってしまう
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, closes_at) VALUES
        ('t1', '正しい', '説明', 10, '${T}', '${T}', '2027-01-01T00:00:00.000Z'),
        ('t2', 'ミリ秒なし', '説明', 10, '${T}', '${T}', '2027-01-01T00:00:00Z')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES ('p1', 't2', 'u1', 'completed', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_at) VALUES ('e1', 'u1', 10, 'task', 'p1', 'ミリ秒なし', 'grant:p1:1', '${T}')`,
    ),
  ]);
  tasksBefore = await all("SELECT * FROM tasks ORDER BY id");
  progressBefore = await all("SELECT * FROM progress ORDER BY id");
  entriesBefore = await all("SELECT * FROM point_entries ORDER BY id");
  schemaBefore = await dumpSchema();
});

test("0007 は CHECK で失敗し、適用済みとして記録されない", async () => {
  // 0007 までだけを渡す（0008 以降の成否に左右されないように）
  await expect(applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1))).rejects.toThrow(
    /tasks_closes_at_format/,
  );
  const names = (await all("SELECT name FROM d1_migrations")).map((r) => r.name);
  expect(names).toHaveLength(index);
  expect(names).not.toContain("0007_tasks_closes_at_check.sql");
});

test("失敗したあとも、行・値・テーブルの定義は流す前のまま", async () => {
  expect(tasksBefore).toHaveLength(2);
  expect(await all("SELECT * FROM tasks ORDER BY id")).toEqual(tasksBefore);
  expect(await all("SELECT * FROM progress ORDER BY id")).toEqual(progressBefore);
  expect(await all("SELECT * FROM point_entries ORDER BY id")).toEqual(entriesBefore);
  expect(await dumpSchema()).toEqual(schemaBefore);
  expect(await all("PRAGMA foreign_key_check")).toEqual([]);
});
