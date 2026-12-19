import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";

// 行が入った DB に 0004_point_entries を流したときのテスト。
// ふだんのテスト用の DB（env.DB）は空の状態から全部のマイグレーションを流すので、
// 0004 の「旧表から新しい表への写し」と「名前の付け替え」が壊れても気づけない。
// そこで、マイグレーションを自動では流さない MIGRATION_DB に、0003 まで流す → 行を入れる → 残りを流す、の順で試す。

const db = env.MIGRATION_DB;
const T = "2026-12-19T00:00:00.000Z";

const all = async <T>(sql: string) => (await db.prepare(sql).all<T>()).results;

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0004_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, is_admin, created_at, updated_at) VALUES
        ('u1', 1, 'member', 0, '${T}', '${T}'),
        ('u2', 2, 'admin', 1, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, status, capacity, closes_at) VALUES
        ('t1', '定員あり', '説明', 10, '${T}', '${T}', 'u2', 'open', 3, NULL),
        ('t2', '締め切りあり', '説明', 20, '${T}', '${T}', NULL, 'closed', NULL, '2027-01-01T00:00:00.000Z')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'in_progress', NULL, '${T}', '${T}'),
        ('p2', 't2', 'u1', 'released', 'member', '${T}', '${T}'),
        ('p3', 't2', 'u2', 'released', 'admin', '${T}', '${T}'),
        ('p4', 't1', 'u2', 'submitted', NULL, '${T}', '${T}')`,
    ),
  ]);

  // 0004 から 0008 までを流す。適用済みのものは d1_migrations に記録されているので、先頭から渡しても 0004 から流れる。
  // 0009 以降は渡さない（列の追加などで、このファイルの列や行の比べ方が変わらないように）
  const end = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0009_"));
  expect(end).toBeGreaterThan(index);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, end));
});

describe("行が入った DB に 0004 を流す", () => {
  test("0004 が適用済みとして記録される", async () => {
    const rows = await all<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    expect(rows.map((r) => r.name)).toContain("0004_point_entries.sql");
  });

  test("ユーザーの行が残る", async () => {
    const rows = await all<{ id: string }>("SELECT id FROM users ORDER BY id");
    expect(rows.map((r) => r.id)).toEqual(["u1", "u2"]);
  });

  test("タスクの行と値が残り、type は contribution になる", async () => {
    const rows = await all("SELECT * FROM tasks ORDER BY id");
    expect(rows).toEqual([
      {
        id: "t1",
        title: "定員あり",
        description: "説明",
        reward_points: 10,
        created_at: T,
        updated_at: T,
        created_by: "u2",
        status: "open",
        capacity: 3,
        closes_at: null,
        type: "contribution",
      },
      {
        id: "t2",
        title: "締め切りあり",
        description: "説明",
        reward_points: 20,
        created_at: T,
        updated_at: T,
        created_by: null,
        status: "closed",
        capacity: null,
        closes_at: "2027-01-01T00:00:00.000Z",
        type: "contribution",
      },
    ]);
  });

  test("進捗の行と値が残る", async () => {
    const rows = await all("SELECT * FROM progress ORDER BY id");
    expect(rows).toEqual([
      {
        id: "p1",
        task_id: "t1",
        user_id: "u1",
        status: "in_progress",
        released_reason: null,
        // 0008 で足した列。このテストは 0008 までを流すので、ここに出る
        released_note: null,
        created_at: T,
        updated_at: T,
      },
      {
        id: "p2",
        task_id: "t2",
        user_id: "u1",
        status: "released",
        released_reason: "member",
        // 0008 で足した列。このテストは 0008 までを流すので、ここに出る
        released_note: null,
        created_at: T,
        updated_at: T,
      },
      {
        id: "p3",
        task_id: "t2",
        user_id: "u2",
        status: "released",
        released_reason: "admin",
        // 0008 で足した列。このテストは 0008 までを流すので、ここに出る
        released_note: null,
        created_at: T,
        updated_at: T,
      },
      {
        id: "p4",
        task_id: "t1",
        user_id: "u2",
        status: "submitted",
        released_reason: null,
        // 0008 で足した列。このテストは 0008 までを流すので、ここに出る
        released_note: null,
        created_at: T,
        updated_at: T,
      },
    ]);
  });

  test("progress から付与の列がなくなる", async () => {
    const columns = await all<{ name: string }>("PRAGMA table_info(progress)");
    expect(columns.map((c) => c.name)).toEqual([
      "id",
      "task_id",
      "user_id",
      "status",
      "released_reason",
      "created_at",
      "updated_at",
      // 0008 で足した列（ADD COLUMN なので最後に付く）
      "released_note",
    ]);
  });

  test("progress の外部キーは tasks と users を restrict で参照する", async () => {
    const fks = await all<{ table: string; from: string; on_delete: string }>(
      "PRAGMA foreign_key_list(progress)",
    );
    expect(fks.map(({ table, from, on_delete }) => ({ table, from, on_delete }))).toEqual(
      expect.arrayContaining([
        { table: "tasks", from: "task_id", on_delete: "RESTRICT" },
        { table: "users", from: "user_id", on_delete: "RESTRICT" },
      ]),
    );
    expect(fks).toHaveLength(2);
  });

  test("外部キーの違反がない", async () => {
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("作り直した表の索引がある", async () => {
    const rows = await all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('progress', 'point_entries') AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toEqual([
      "point_entries_created_at_id_idx",
      "point_entries_dedupe_key_unique",
      "point_entries_progress_id_idx",
      "point_entries_reverses_entry_id_unique",
      "point_entries_user_id_created_at_id_idx",
      "progress_active_task_user_unique",
      "progress_task_id_idx",
      // 0005 で足した索引。このテストは 0008 までを流すので、ここに出る
      "progress_user_active_created_at_id_idx",
      // 0008 で足した索引
      "progress_user_admin_released_idx",
    ]);
  });

  test("部分一意インデックスが生きている（外れた人の再参加は入り、二重参加は断る）", async () => {
    await db
      .prepare(
        `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES ('p5', 't2', 'u1', 'in_progress', '${T}', '${T}')`,
      )
      .run();
    await expect(
      db
        .prepare(
          `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES ('p6', 't1', 'u1', 'submitted', '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: progress\.task_id, progress\.user_id/);
  });

  test("作り直した tasks の CHECK が効く（名前の付け替えのあとも列を参照できる）", async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, capacity, type) VALUES ('t3', 'g', '説明', 1, '${T}', '${T}', 3, 'growth')`,
        )
        .run(),
    ).rejects.toThrow(/tasks_growth_unlimited/);
  });

  test("参加の記録があるタスクは消せない", async () => {
    await expect(db.prepare("DELETE FROM tasks WHERE id = 't1'").run()).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });

  test("移行後の進捗に台帳の行を足せる", async () => {
    await db
      .prepare(
        `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_by, created_at) VALUES ('e1', 'u2', 10, 'task', 'p4', '定員あり', 'grant:p4:1', 'u1', '${T}')`,
      )
      .run();
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });
});
