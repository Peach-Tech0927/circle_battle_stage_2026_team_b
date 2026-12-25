import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { countUnread } from "../src/notifications/queries";

// 行が入った DB に 0015_notifications_admin_granted（notifications の CHECK を変えるための作り直し）を流したときのテスト。
// migration-0013.test.ts と同じく、MIGRATION_DB に 0014 まで流す → 行を入れる → 0015 を流す。
// 通知・既読・未読の件数・通し番号（既読の境界）が失われないことを確かめる

const db = env.MIGRATION_DB;
const T = "2026-12-25T00:00:00.000Z";

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

const tables = [
  "users",
  "tasks",
  "progress",
  "point_entries",
  "notifications",
  "notification_reads",
] as const;
const dumpRows = async () => {
  const rows: Record<string, Record<string, unknown>[]> = {};
  for (const table of tables) rows[table] = await all(`SELECT * FROM ${table} ORDER BY 1, 2`);
  return rows;
};
const indexesOf = () =>
  all(
    "SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('notifications', 'notification_reads') AND sql IS NOT NULL ORDER BY name",
  );
const foreignKeysOf = async (table: string) =>
  (
    await all<{ from: string; table: string; to: string; on_delete: string }>(
      `PRAGMA foreign_key_list(${table})`,
    )
  )
    .map((fk) => `${fk.from} → ${fk.table}.${fk.to} (${fk.on_delete})`)
    .sort();
/** 利用者ごとの未読の件数（アプリと同じ countUnread で数える） */
const unreadCounts = async () => ({
  u1: await countUnread(db, "u1"),
  u2: await countUnread(db, "u2"),
});
const snapshot = async () => ({
  rows: await dumpRows(),
  indexes: await indexesOf(),
  foreignKeys: [await foreignKeysOf("notifications"), await foreignKeysOf("notification_reads")],
  unread: await unreadCounts(),
});

let before: Awaited<ReturnType<typeof snapshot>>;
let after: Awaited<ReturnType<typeof snapshot>>;

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0015_"));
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
      `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'completed', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e1', 'u1', 10, 'task', 'p1', '部室の掃除', 'grant:p1:1', 'u2', '${T}')`,
    ),
    // いまある 8 種類すべてと、いちばん新しい n12（下で消す）。
    // 3 番は、マイグレーションが入れて消す仮の行とたまたま同じ id の通知
    db.prepare(
      `INSERT INTO notifications (seq, id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at) VALUES
        (1, 'n1', 'announcement', NULL, NULL, 'お知らせ', '本文', NULL, 'u2', '${T}', '${T}'),
        (2, 'n2', 'task_published', NULL, 't1', '部室の掃除', NULL, 10, 'u2', '${T}', '${T}'),
        (3, '__keep_seq', 'announcement', NULL, NULL, '同じ id のお知らせ', '本文', NULL, 'u2', '${T}', '${T}'),
        (4, 'n4', 'approved', 'u1', 't1', '部室の掃除', NULL, 10, 'u2', '${T}', '${T}'),
        (5, 'n5', 'rejected', 'u1', 't1', '部室の掃除', NULL, NULL, 'u2', '${T}', '${T}'),
        (6, 'n6', 'removed', 'u1', 't1', '部室の掃除', NULL, NULL, 'u2', '${T}', '${T}'),
        (7, 'n7', 'reversed', 'u1', 't1', '部室の掃除', NULL, -10, 'u2', '${T}', '${T}'),
        (8, 'n8', 'encounter_granted', 'u1', NULL, 'すもも', NULL, 10, 'u2', '${T}', '${T}'),
        (9, 'n9', 'returned', 'u1', 't1', '部室の掃除', NULL, NULL, 'u2', '${T}', '${T}'),
        (12, 'n12', 'announcement', NULL, NULL, '消すお知らせ', '本文', NULL, 'u2', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notification_reads (user_id, notification_id, read_at) VALUES
        ('u1', 'n5', '${T}'), ('u2', 'n2', '${T}'), ('u2', '__keep_seq', '${T}')`,
    ),
    // 4 番まで既読にした人がいて、いちばん新しい 12 番のお知らせは消されている（残る最大は 9 番）
    db.prepare("UPDATE users SET notifications_read_seq = 4 WHERE id = 'u1'"),
    db.prepare("DELETE FROM notifications WHERE id = 'n12'"),
  ]);
  before = await snapshot();

  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
  after = await snapshot();
});

describe("行が入った DB に 0015 を流す", () => {
  test("どの表の行もそのまま残り、外部キーの違反がない", async () => {
    // 比べる元が空だと、空どうしで一致してしまうので、入れた行が読めていることを先に確かめる
    expect(before.rows.notifications).toHaveLength(9);
    expect(before.rows.notification_reads).toHaveLength(3);
    expect(after.rows).toEqual(before.rows);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("仮の行と同じ id（__keep_seq）の通知とその既読は消えず、仮の行は残らない", async () => {
    expect(await all("SELECT seq, title FROM notifications WHERE id = '__keep_seq'")).toEqual([
      { seq: 3, title: "同じ id のお知らせ" },
    ]);
    expect(
      await all("SELECT user_id FROM notification_reads WHERE notification_id = '__keep_seq'"),
    ).toEqual([{ user_id: "u2" }]);
  });

  test("利用者ごとの未読の件数が前と同じ", () => {
    // u1 は境界（4 番）より後の 5 件のうち 1 件が既読。u2 は全員向けの 3 件のうち 2 件が既読
    expect(before.unread).toEqual({ u1: 4, u2: 1 });
    expect(after.unread).toEqual(before.unread);
  });

  test("索引と外部キーは作り直す前と同じで、作業用の表は残らない", async () => {
    expect(before.indexes).not.toEqual([]);
    expect(after.indexes).toEqual(before.indexes);
    expect(after.foreignKeys).toEqual(before.foreignKeys);
    expect(
      await all(
        "SELECT name FROM sqlite_master WHERE name LIKE '\\_\\_new%' ESCAPE '\\' OR name LIKE '\\_\\_old%' ESCAPE '\\'",
      ),
    ).toEqual([]);
  });

  test("admin_granted が入り、seq は消した通知の番号を使い回さず、最後に振った番号の続きになる", async () => {
    await db
      .prepare(
        `INSERT INTO notifications (id, kind, recipient_id, title, created_by, created_at, updated_at)
         VALUES ('n13', 'admin_granted', 'u1', '運営になりました', 'u2', '${T}', '${T}')`,
      )
      .run();
    expect(await all("SELECT seq FROM notifications WHERE id = 'n13'")).toEqual([{ seq: 13 }]);
    expect((await unreadCounts()).u1).toBe(before.unread.u1 + 1);
  });

  test("通知を消すと、その既読も消える（作り直したあとも cascade が効く）", async () => {
    await db.prepare("DELETE FROM notifications WHERE id = 'n5'").run();
    expect(await all("SELECT * FROM notification_reads WHERE notification_id = 'n5'")).toEqual([]);
  });

  test.each([
    ["宛先がない", "NULL", "NULL", "NULL", "NULL"],
    ["タスクがある", "'u1'", "'t1'", "NULL", "NULL"],
    ["本文がある", "'u1'", "NULL", "'本文'", "NULL"],
    ["点数がある", "'u1'", "NULL", "NULL", "10"],
  ])("CHECK: admin_granted は、%s と入らない", async (_, recipient, task, body, points) => {
    await expect(
      db
        .prepare(
          `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_at, updated_at)
           VALUES ('bad', 'admin_granted', ${recipient}, ${task}, '運営になりました', ${body}, ${points}, '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/notifications_kind_fields/);
  });

  test("CHECK: 知らない種類は入らない", async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO notifications (id, kind, recipient_id, title, created_at, updated_at)
           VALUES ('bad', 'admin_revoked', 'u1', 'x', '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/notifications_kind_values/);
  });
});
