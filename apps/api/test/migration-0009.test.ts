import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";

// 行が入った DB に 0009_notifications（notifications・notification_reads の追加と users.notifications_read_seq の追加）を流したときのテスト。
// migration-0006.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0008 まで流す → 行を入れる → 残りを流す

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0009_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, is_admin, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 0, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, 1, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, type)
       VALUES ('t1', '掃除', '説明', 10, '${T}', '${T}', 'u2', 'growth')`,
    ),
  ]);

  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

test("既にいる利用者の行は残り、notifications_read_seq は 0 になる", async () => {
  const users = await db
    .prepare(
      "SELECT id, github_username, name, is_admin, updated_at, notifications_read_seq FROM users ORDER BY id",
    )
    .all();
  expect(users.results).toEqual([
    {
      id: "u1",
      github_username: "member",
      name: "桃",
      is_admin: 0,
      updated_at: T,
      notifications_read_seq: 0,
    },
    {
      id: "u2",
      github_username: "admin",
      name: null,
      is_admin: 1,
      updated_at: T,
      notifications_read_seq: 0,
    },
  ]);
});

test("通知の表は空で作られ、最初の行の seq は 1 から振られる", async () => {
  const count = await db.prepare("SELECT count(*) AS n FROM notifications").first<{ n: number }>();
  expect(count?.n).toBe(0);
  await db
    .prepare(
      `INSERT INTO notifications (id, kind, task_id, title, points, created_by, created_at, updated_at)
       VALUES ('n1', 'task_published', 't1', '掃除', 10, 'u2', '${T}', '${T}')`,
    )
    .run();
  const row = await db.prepare("SELECT seq FROM notifications WHERE id = 'n1'").first();
  expect(row).toEqual({ seq: 1 });
});

test("seq は AUTOINCREMENT で作られている", async () => {
  const table = await db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'")
    .first<{ sql: string }>();
  expect(table?.sql).toMatch(/`seq` integer PRIMARY KEY AUTOINCREMENT/);
});
