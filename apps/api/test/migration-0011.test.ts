import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";

// 行が入った DB に 0011_encounters（devices・encounters の追加と、point_entries の作り直し）を流したときのテスト。
// migration-0004.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0010 まで流す → 行を入れる → 0011 を流す。
// point_entries は自分自身を参照する列（reverses_entry_id）を持つので、取り消しの行の参照先が残ることを特に確かめる。
// 空の DB に 0000〜0011 を順に流す形は、テストの準備（test/apply-migrations.ts）が env.DB に対して行っているので、そちらも下で確かめる。

const db = env.MIGRATION_DB;
const T = "2026-12-19T00:00:00.000Z";

/** 比べる表と、並べる順。notification_reads は id を持たないので主キーの順にする */
const TABLES = {
  users: "id",
  sessions: "id",
  tasks: "id",
  progress: "id",
  point_entries: "id",
  notifications: "seq",
  notification_reads: "user_id, notification_id",
} as const;

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

/** 全テーブルの全列を読む */
async function dumpRows() {
  const rows: Record<string, Record<string, unknown>[]> = {};
  for (const [table, order] of Object.entries(TABLES)) {
    rows[table] = await all(`SELECT * FROM ${table} ORDER BY ${order}`);
  }
  return rows;
}

/** 0011 を流す前に保存した値 */
let before: Record<string, Record<string, unknown>[]> = {};
/** 0011 を流した直後に保存した値。あとのテストが行を足す前の状態で比べる */
let after: Record<string, Record<string, unknown>[]> = {};

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0011_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, is_admin, notifications_read_seq, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 0, 1, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, 1, 0, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES
        ('s1', 'u1', 2000000000, '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, type) VALUES
        ('t1', 'タスク', '説明', 10, '${T}', '${T}', 'u2', 'growth')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, released_note, submit_notified_at, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'completed', NULL, NULL, '${T}', '${T}', '${T}'),
        ('p2', 't1', 'u2', 'released', 'admin', '理由', NULL, '${T}', '${T}')`,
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
    db.prepare(
      `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at) VALUES
        ('n1', 'approved', 'u1', 't1', 'タスク', NULL, 10, 'u2', '${T}', '${T}'),
        ('n2', 'reversed', 'u1', 't1', 'タスク', NULL, -10, 'u2', '${T}', '${T}'),
        ('n3', 'announcement', NULL, NULL, 'お知らせ', '本文', NULL, 'u2', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notification_reads (user_id, notification_id, read_at) VALUES
        ('u1', 'n3', '${T}')`,
    ),
  ]);
  before = await dumpRows();
  expect(await all("PRAGMA foreign_key_check")).toEqual([]);

  // 0011 だけを流す（0011 までを渡す。適用済みのものは d1_migrations に記録されているので流れない）。
  // 0012 以降ができても、このファイルの比べ方が変わらないようにする
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
  after = await dumpRows();
});

describe("行が入った DB に 0011 を流す", () => {
  test("0011 が適用済みとして記録される", async () => {
    const rows = await all<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    expect(rows.map((r) => r.name)).toContain("0011_encounters.sql");
  });

  test("全テーブルの全行の全列が前と同じで、台帳の encounter_id は NULL", async () => {
    // 入れた行がそのまま読めていることを先に確かめる（比べる元が空だと、空どうしで一致してしまう）
    expect(before.users).toHaveLength(2);
    expect(before.sessions).toHaveLength(1);
    expect(before.tasks).toHaveLength(1);
    expect(before.progress).toHaveLength(2);
    expect(before.point_entries).toHaveLength(5);
    expect(before.notifications).toHaveLength(3);
    expect(before.notification_reads).toHaveLength(1);
    const { point_entries: entriesBefore, ...othersBefore } = before;
    const { point_entries: entriesAfter, ...othersAfter } = after;
    expect(othersAfter).toEqual(othersBefore);
    expect(entriesAfter).toEqual(entriesBefore!.map((row) => ({ ...row, encounter_id: null })));
  });

  test("外部キーの違反が無く、作り直した表に __new_ の名前が残っていない", async () => {
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    const fks = (
      await all<{ table: string; from: string; on_delete: string }>(
        "PRAGMA foreign_key_list(point_entries)",
      )
    )
      .map(({ table, from, on_delete }) => `${from}->${table}:${on_delete}`)
      .sort();
    expect(fks).toEqual([
      "created_by->users:SET NULL",
      "encounter_id->encounters:RESTRICT",
      "progress_id->progress:RESTRICT",
      "reverses_entry_id->point_entries:RESTRICT",
      "user_id->users:RESTRICT",
    ]);
    const leftovers = await all(
      "SELECT name FROM sqlite_master WHERE sql LIKE '%\\_\\_new\\_%' ESCAPE '\\'",
    );
    expect(leftovers).toEqual([]);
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

describe("空の DB に 0000〜0011 を順に流す（テストの準備が env.DB に流したもの）", () => {
  const allOnDb = async <R = Record<string, unknown>>(sql: string) =>
    (await env.DB.prepare(sql).all<R>()).results;

  test("0011 まで適用済みとして記録され、外部キーの違反が無い", async () => {
    const rows = await allOnDb<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    const names = rows.map((r) => r.name);
    expect(names).toContain("0010_progress_submit_notified_at.sql");
    expect(names).toContain("0011_encounters.sql");
    expect(await allOnDb("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("devices・encounters があり、台帳に encounter_id の列がある", async () => {
    const tables = await allOnDb<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('devices', 'encounters') ORDER BY name",
    );
    expect(tables.map((t) => t.name)).toEqual(["devices", "encounters"]);
    const columns = await allOnDb<{ name: string }>("PRAGMA table_info(point_entries)");
    expect(columns.map((c) => c.name)).toContain("encounter_id");
  });
});
