import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, expect, test } from "vitest";

// 行が入った DB に 0006_users_disabled_at（users.disabled_at の追加と health_checks の削除）を流したときのテスト。
// migration-0004.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0005 まで流す → 行を入れる → 残りを流す

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0006_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, is_admin, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 0, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, 1, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('s1', 'u1', 9999999999, '${T}')`,
    ),
    db.prepare(`INSERT INTO health_checks (checked_at) VALUES ('${T}')`),
  ]);

  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

test("ユーザーとセッションの行は残り、disabled_at は null（全員が有効）になる", async () => {
  const users = await db
    .prepare("SELECT id, github_username, name, is_admin, disabled_at FROM users ORDER BY id")
    .all();
  expect(users.results).toEqual([
    { id: "u1", github_username: "member", name: "桃", is_admin: 0, disabled_at: null },
    { id: "u2", github_username: "admin", name: null, is_admin: 1, disabled_at: null },
  ]);
  const sessions = await db.prepare("SELECT id, user_id FROM sessions").all();
  expect(sessions.results).toEqual([{ id: "s1", user_id: "u1" }]);
});

test("health_checks のテーブルはなくなる", async () => {
  const tables = await db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'health_checks'")
    .all();
  expect(tables.results).toEqual([]);
});
