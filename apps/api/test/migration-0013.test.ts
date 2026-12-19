import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";

// 行が入った DB に 0013_returned_submission（progress の差し戻しの列と、notifications の作り直し）を流したときのテスト。
// migration-0008.test.ts と同じく、MIGRATION_DB に 0012 まで流す → 行を入れる → 0013 を流す。
// 通知・既読・通し番号（既読の境界）が失われないことを確かめる

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

const tables = ["progress", "point_entries", "notifications", "notification_reads"] as const;
const before: Record<string, Record<string, unknown>[]> = {};
const columnsOf = async (table: string) =>
  (await all<{ name: string }>(`PRAGMA table_info(${table})`)).map((c) => c.name);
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
let indexesBefore: Record<string, unknown>[];
let foreignKeysBefore: string[][];

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0013_"));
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
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, released_note, submit_notified_at, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'released', 'admin', '理由', NULL, '${T}', '${T}'),
        ('p2', 't1', 'u1', 'completed', NULL, NULL, '${T}', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e1', 'u1', 10, 'task', 'p2', '部室の掃除', 'grant:p2:1', 'u2', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notifications (seq, id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at) VALUES
        (1, 'n1', 'announcement', NULL, NULL, 'お知らせ', '本文', NULL, 'u2', '${T}', '${T}'),
        (2, 'n2', 'task_published', NULL, 't1', '部室の掃除', NULL, 10, 'u2', '${T}', '${T}'),
        (4, 'n4', 'approved', 'u1', 't1', '部室の掃除', NULL, 10, 'u2', '${T}', '${T}'),
        (5, 'n5', 'rejected', 'u1', 't1', '部室の掃除', NULL, NULL, 'u2', '${T}', '${T}'),
        (6, 'n6', 'encounter_granted', 'u1', NULL, 'すもも', NULL, 10, 'u2', '${T}', '${T}'),
        (9, 'n9', 'announcement', NULL, NULL, '消すお知らせ', '本文', NULL, 'u2', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notification_reads (user_id, notification_id, read_at) VALUES
        ('u1', 'n1', '${T}'), ('u2', 'n2', '${T}')`,
    ),
    // 4 番まで既読にした人がいて、いちばん新しい 9 番のお知らせは消されている（残る最大は 6 番）
    db.prepare("UPDATE users SET notifications_read_seq = 4 WHERE id = 'u1'"),
    db.prepare("DELETE FROM notifications WHERE id = 'n9'"),
  ]);
  for (const table of tables) before[table] = await all(`SELECT * FROM ${table} ORDER BY 1, 2`);
  indexesBefore = await indexesOf();
  foreignKeysBefore = [
    await foreignKeysOf("notifications"),
    await foreignKeysOf("notification_reads"),
  ];

  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
});

describe("行が入った DB に 0013 を流す", () => {
  test("通知・既読・台帳の行がそのまま残り、外部キーの違反がない", async () => {
    for (const table of ["point_entries", "notifications", "notification_reads"] as const) {
      expect(await all(`SELECT * FROM ${table} ORDER BY 1, 2`)).toEqual(before[table]);
    }
    expect(before.notification_reads).toHaveLength(2);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("progress の行は残り、差し戻しの日時と理由は null になる", async () => {
    expect(await all("SELECT * FROM progress ORDER BY 1, 2")).toEqual(
      before.progress?.map((row) => ({ ...row, returned_at: null, returned_note: null })),
    );
    expect((await columnsOf("progress")).slice(-2)).toEqual(["returned_at", "returned_note"]);
  });

  test("索引と外部キーは作り直す前と同じで、作業用の表は残らない", async () => {
    expect(await indexesOf()).toEqual(indexesBefore);
    expect([
      await foreignKeysOf("notifications"),
      await foreignKeysOf("notification_reads"),
    ]).toEqual(foreignKeysBefore);
    expect(
      await all(
        "SELECT name FROM sqlite_master WHERE name LIKE '\\_\\_new%' ESCAPE '\\' OR name LIKE '\\_\\_old%' ESCAPE '\\'",
      ),
    ).toEqual([]);
  });

  test("次の通知の seq は、消した通知の番号を使い回さず、最後に振った番号の続きになる", async () => {
    await db
      .prepare(
        `INSERT INTO notifications (id, kind, recipient_id, task_id, title, created_at, updated_at)
         VALUES ('n10', 'returned', 'u1', 't1', '部室の掃除', '${T}', '${T}')`,
      )
      .run();
    expect(await all("SELECT seq FROM notifications WHERE id = 'n10'")).toEqual([{ seq: 10 }]);
  });

  test("通知を消すと、その既読も消える（作り直したあとも cascade が効く）", async () => {
    await db.prepare("DELETE FROM notifications WHERE id = 'n1'").run();
    expect(await all("SELECT * FROM notification_reads WHERE notification_id = 'n1'")).toHaveLength(
      0,
    );
  });

  test.each([
    ["宛先がない", "NULL", "'t1'", "NULL", "NULL"],
    ["タスクがない", "'u1'", "NULL", "NULL", "NULL"],
    ["本文がある", "'u1'", "'t1'", "'本文'", "NULL"],
    ["点数がある", "'u1'", "'t1'", "NULL", "10"],
  ])("CHECK: returned は、%s と入らない", async (_, recipient, task, body, points) => {
    await expect(
      db
        .prepare(
          `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_at, updated_at)
           VALUES ('bad', 'returned', ${recipient}, ${task}, '部室の掃除', ${body}, ${points}, '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/notifications_kind_fields/);
  });

  test.each([
    ["日時だけ", `'${T}'`, "NULL"],
    ["理由だけ", "NULL", "'理由'"],
    ["空の理由", `'${T}'`, "''"],
    ["201 文字の理由", `'${T}'`, `'${"あ".repeat(201)}'`],
  ])("CHECK: 差し戻しの日時と理由に、%s は入らない", async (_, at, note) => {
    await expect(
      db
        .prepare(`UPDATE progress SET returned_at = ${at}, returned_note = ${note} WHERE id = 'p2'`)
        .run(),
    ).rejects.toThrow(/progress_returned_note/);
  });
});
