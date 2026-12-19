import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";

// 行が入った DB に 0007_encounters（devices・encounters の追加と、point_entries の作り直し）を流したときのテスト。
// migration-0004.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0006 まで流す → 行を入れる → 残りを流す。
// point_entries は自分自身を参照する列（reverses_entry_id）を持つので、取り消しの行の参照先が残ることを特に確かめる。

const db = env.MIGRATION_DB;
const T = "2026-12-19T00:00:00.000Z";

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

let before: Record<string, unknown>[] = [];

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0007_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, is_admin, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 0, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, 1, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, type) VALUES
        ('t1', 'タスク', '説明', 10, '${T}', '${T}', 'u2', 'growth')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'completed', '${T}', '${T}')`,
    ),
    // 付与 → 取り消し → 再付与と、運営の修正（進捗あり・なし）
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, reverses_entry_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e1', 'u1', 10, 'task', 'p1', NULL, 'タスク', 'grant:p1:1', 'u2', '2026-12-19T01:00:00.000Z'),
        ('e2', 'u1', -10, 'reversal', 'p1', 'e1', 'タスク', 'reverse:e1', 'u2', '2026-12-19T02:00:00.000Z'),
        ('e3', 'u1', 12, 'task', 'p1', NULL, 'タスク', 'grant:p1:2', NULL, '2026-12-19T03:00:00.000Z'),
        ('e4', 'u1', -3, 'adjustment', NULL, NULL, '', 'adjust:1', 'u2', '2026-12-19T04:00:00.000Z'),
        ('e5', 'u2', 5, 'adjustment', 'p1', NULL, 'タスク', 'adjust:2', 'u2', '2026-12-19T05:00:00.000Z')`,
    ),
  ]);
  before = await all("SELECT * FROM point_entries ORDER BY id");

  // 0007 から後を流す。適用済みのものは d1_migrations に記録されているので、全部渡しても 0007 から流れる
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

describe("行が入った DB に 0007 を流す", () => {
  test("0007 が適用済みとして記録される", async () => {
    const rows = await all<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    expect(rows.map((r) => r.name)).toContain("0007_encounters.sql");
  });

  test("台帳の全部の行の全部の列が前と同じで、encounter_id は NULL", async () => {
    const after = await all("SELECT * FROM point_entries ORDER BY id");
    expect(before).toHaveLength(5);
    expect(after).toEqual(before.map((row) => ({ ...row, encounter_id: null })));
  });

  test("外部キーの違反が無く、作り直した表に __new_ の名前が残っていない", async () => {
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    const tables = await all<{ name: string; sql: string }>(
      "SELECT name, sql FROM sqlite_master WHERE sql LIKE '%__new_%'",
    );
    expect(tables).toEqual([]);
  });

  test("索引が全部ある", async () => {
    const rows = await all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('point_entries', 'devices', 'encounters') AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toEqual([
      "devices_api_key_hash_unique",
      "devices_beacon_id_unique",
      "devices_user_id_unique",
      "encounters_met_at_id_idx",
      "encounters_pair_day_unique",
      "encounters_pending_idx",
      "point_entries_created_at_id_idx",
      "point_entries_dedupe_key_unique",
      "point_entries_encounter_id_idx",
      "point_entries_progress_id_idx",
      "point_entries_reverses_entry_id_unique",
      "point_entries_user_id_created_at_id_idx",
    ]);
  });

  test("取り消しの行の参照先が残っていて、参照されている付与は消せない", async () => {
    await expect(db.prepare("DELETE FROM point_entries WHERE id = 'e1'").run()).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    // 同じ付与をもう一度取り消す行は、一意の索引で断る
    await expect(
      db
        .prepare(
          `INSERT INTO point_entries (id, user_id, points, reason, progress_id, reverses_entry_id, task_title, dedupe_key, created_at)
           VALUES ('e9', 'u1', -10, 'reversal', 'p1', 'e1', 'タスク', 'reverse:e1:again', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: point_entries\.reverses_entry_id/);
  });

  test("移行前の付与に、新しい取り消しの行を足せる", async () => {
    await db
      .prepare(
        `INSERT INTO point_entries (id, user_id, points, reason, progress_id, reverses_entry_id, task_title, dedupe_key, created_at)
         VALUES ('e6', 'u1', -12, 'reversal', 'p1', 'e3', 'タスク', 'reverse:e3', '${T}')`,
      )
      .run();
    // 存在しない付与を取り消す行は、作り直した表でも外部キーで断る
    await expect(
      db
        .prepare(
          `INSERT INTO point_entries (id, user_id, points, reason, progress_id, reverses_entry_id, task_title, dedupe_key, created_at)
           VALUES ('e7', 'u1', -12, 'reversal', 'p1', 'nope', 'タスク', 'reverse:nope', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("作り直した表の CHECK が効く（名前を変えたあとも列を参照できる）", async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_at)
           VALUES ('e8', 'u1', 10, 'encounter', 'p1', 'x', 'x', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/point_entries_reason_fields/);
  });
});
