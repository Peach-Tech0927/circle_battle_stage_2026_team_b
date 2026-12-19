import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";

// 行が入った DB に 0008_progress_submit_notified_at（progress に submit_notified_at を足すだけ）を流したときのテスト。
// migration-0004.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0007 まで流す → 行を入れる → 0008 を流す

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

type SchemaRow = { name: string; sql: string | null };
const indexesOfProgress = async () =>
  (
    await db
      .prepare(
        "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'progress' ORDER BY name",
      )
      .all<SchemaRow>()
  ).results;

let indexesBefore: SchemaRow[] = [];

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0008_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, is_admin, created_at, updated_at) VALUES
        ('u1', 1, 'member', 0, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, status) VALUES
        ('t1', '掃除', '説明', 10, '${T}', '${T}', 'open')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'released', 'member', '${T}', '${T}'),
        ('p2', 't1', 'u1', 'submitted', NULL, '${T}', '${T}')`,
    ),
  ]);
  indexesBefore = await indexesOfProgress();

  // 0008 までを渡す（0009 以降の変更に左右されないように）
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
});

test("progress の行はそのまま残り、submit_notified_at は null になる", async () => {
  const rows = await db
    .prepare(
      "SELECT id, status, released_reason, created_at, updated_at, submit_notified_at FROM progress ORDER BY id",
    )
    .all();
  expect(rows.results).toEqual([
    {
      id: "p1",
      status: "released",
      released_reason: "member",
      created_at: T,
      updated_at: T,
      submit_notified_at: null,
    },
    {
      id: "p2",
      status: "submitted",
      released_reason: null,
      created_at: T,
      updated_at: T,
      submit_notified_at: null,
    },
  ]);
});

test("列を足すだけで、索引は変わらない（テーブルを作り直していない）", async () => {
  const columns = await db.prepare("PRAGMA table_info(progress)").all<{
    name: string;
    notnull: number;
  }>();
  expect(columns.results.at(-1)).toMatchObject({ name: "submit_notified_at", notnull: 0 });
  expect(await indexesOfProgress()).toEqual(indexesBefore);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});
