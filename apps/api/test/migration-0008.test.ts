import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";

// 行が入った DB に 0008_progress_released_note（progress.released_note の追加と、その CHECK・部分索引）を流したときのテスト。
// migration-0006.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0007 まで流す → 行を入れる → 0008 を流す。
// 0008 は表を作り直さず ADD COLUMN で足すので、行も、progress を参照する point_entries もそのまま残る

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

/** 0008 を流す前の progress と point_entries の行 */
let progressBefore: Record<string, unknown>[];
let entriesBefore: Record<string, unknown>[];

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0008_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, is_admin, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 0, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, 1, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, status, type) VALUES
        ('t1', '部室の掃除', '説明', 10, '${T}', '${T}', 'u2', 'open', 'contribution')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'released', 'admin', '${T}', '${T}'),
        ('p2', 't1', 'u1', 'released', 'member', '${T}', '${T}'),
        ('p3', 't1', 'u1', 'completed', NULL, '${T}', '${T}'),
        ('p4', 't1', 'u2', 'in_progress', NULL, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e1', 'u1', 10, 'task', 'p3', '部室の掃除', 'grant:p3:1', 'u2', '${T}')`,
    ),
  ]);
  progressBefore = await all("SELECT * FROM progress ORDER BY id");
  entriesBefore = await all("SELECT * FROM point_entries ORDER BY id");

  // 0008 までだけを渡す（0009 以降の列の追加などに、このファイルの比べ方が左右されないように）
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
});

describe("行が入った DB に 0008 を流す", () => {
  test("0008 が適用済みとして記録される", async () => {
    const rows = await all<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    expect(rows.map((r) => r.name)).toContain("0008_progress_released_note.sql");
  });

  test("progress の行は残り、released_note は null（理由なし）になる", async () => {
    const rows = await all("SELECT * FROM progress ORDER BY id");
    expect(rows).toEqual(progressBefore.map((row) => ({ ...row, released_note: null })));
  });

  test("progress を参照する台帳の行も残り、外部キーの違反がない", async () => {
    expect(await all("SELECT * FROM point_entries ORDER BY id")).toEqual(entriesBefore);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("released_note は最後の列として足される", async () => {
    const columns = await all<{ name: string }>("PRAGMA table_info(progress)");
    expect(columns.map((c) => c.name)).toEqual([
      "id",
      "task_id",
      "user_id",
      "status",
      "released_reason",
      "created_at",
      "updated_at",
      "released_note",
    ]);
  });

  test("部分索引 progress_user_admin_released_idx ができる", async () => {
    const rows = await all<{ sql: string }>(
      "SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'progress_user_admin_released_idx'",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sql).toContain("(`user_id`,`updated_at`)");
    expect(rows[0]?.sql).toContain(
      '"progress"."status" = \'released\' and "progress"."released_reason" = \'admin\'',
    );
  });

  test("CHECK: 運営に外された行には 1〜200 文字の理由を入れられる", async () => {
    await db
      .prepare("UPDATE progress SET released_note = ?1 WHERE id = 'p1'")
      .bind("あ".repeat(200))
      .run();
    expect((await all("SELECT released_note FROM progress WHERE id = 'p1'"))[0]).toEqual({
      released_note: "あ".repeat(200),
    });
  });

  test.each([
    ["201 文字", "p1", "あ".repeat(201)],
    ["空文字", "p1", ""],
    ["本人の辞退の行", "p2", "理由"],
    ["完了の行", "p3", "理由"],
    ["参加中の行", "p4", "理由"],
  ])("CHECK: %s には理由を入れられない", async (_, id, note) => {
    await expect(
      db.prepare("UPDATE progress SET released_note = ?1 WHERE id = ?2").bind(note, id).run(),
    ).rejects.toThrow(/progress_released_note/);
  });

  test("CHECK: 理由のある行を、外れていない状態や本人の辞退に変えられない", async () => {
    await expect(
      db
        .prepare(
          "UPDATE progress SET status = 'in_progress', released_reason = NULL WHERE id = 'p1'",
        )
        .run(),
    ).rejects.toThrow(/CHECK constraint failed/);
    await expect(
      db.prepare("UPDATE progress SET released_reason = 'member' WHERE id = 'p1'").run(),
    ).rejects.toThrow(/progress_released_note/);
  });
});
