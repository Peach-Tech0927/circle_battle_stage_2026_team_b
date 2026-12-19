import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { countUnread } from "../src/notifications/queries";

// 行が入った DB に 0012_notifications_encounter_granted（notifications の CHECK を変えるための作り直し）を流したときのテスト。
// migration-0011.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0011 まで流す → 行を入れる → 0012 を流す。
// notifications は notification_reads から参照され（ON DELETE CASCADE）、seq は AUTOINCREMENT の続き番号を持つので、
// 既読の行・未読の件数・次に振られる seq が前と同じであることを特に確かめる。

const db = env.MIGRATION_DB;
const T = "2026-12-19T00:00:00.000Z";

/** 比べる表と、並べる順 */
const TABLES = {
  users: "id",
  sessions: "id",
  tasks: "id",
  progress: "id",
  point_entries: "id",
  devices: "id",
  encounters: "id",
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

/** notifications の AUTOINCREMENT の続き番号（sqlite_sequence） */
async function notificationSequence() {
  const rows = await all<{ seq: number }>(
    "SELECT seq FROM sqlite_sequence WHERE name = 'notifications'",
  );
  return rows.map((r) => r.seq);
}

/** 利用者ごとの未読の件数（アプリと同じ countUnread で数える） */
async function unreadCounts() {
  return {
    u1: await countUnread(db, "u1"),
    u2: await countUnread(db, "u2"),
    u3: await countUnread(db, "u3"),
  };
}

let before: Record<string, Record<string, unknown>[]> = {};
let after: Record<string, Record<string, unknown>[]> = {};
let sequenceBefore: number[] = [];
let sequenceAfter: number[] = [];
let unreadBefore: Record<string, number> = {};
let unreadAfter: Record<string, number> = {};

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0012_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    // u1 は境界（notifications_read_seq）が 1。u3 は無効化されたメンバー
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, is_admin, notifications_read_seq, disabled_at, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 0, 1, NULL, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, 1, 0, NULL, '${T}', '${T}'),
        ('u3', 3, 'gone', 'すもも', 0, 0, '${T}', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES ('s1', 'u1', 2000000000, '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, type) VALUES
        ('t1', 'タスク', '説明', 10, '${T}', '${T}', 'u2', 'growth')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, released_note, submit_notified_at, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'completed', NULL, NULL, NULL, '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, encounter_id, reverses_entry_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e1', 'u1', 10, 'task', 'p1', NULL, NULL, 'タスク', 'grant:p1:1', 'u2', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO devices (id, label, beacon_id, api_key_hash, user_id, status, created_at, updated_at) VALUES
        ('d1', 'StickC', 'a1b2c3d4e5f6', 'hash1', 'u1', 'active', '${T}', '${T}'),
        ('d2', 'Pico', 'a1b2c3d4e5f7', 'hash2', 'u3', 'active', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO encounters (id, user_low_id, user_high_id, met_on, met_at, received_at, observer_device_id, peer_device_id) VALUES
        ('m1', 'u1', 'u3', '2026-12-19', '${T}', '${T}', 'd1', 'd2')`,
    ),
    // 6 種類すべてと、いちばん新しい n7（あとで消す）。消すと sqlite_sequence が最大の seq より大きくなる
    db.prepare(
      `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at) VALUES
        ('n1', 'approved', 'u1', 't1', 'タスク', NULL, 10, 'u2', '${T}', '${T}'),
        ('n2', 'reversed', 'u1', 't1', 'タスク', NULL, -10, 'u2', '${T}', '${T}'),
        ('n3', 'announcement', NULL, NULL, 'お知らせ', '本文', NULL, 'u2', '${T}', '2026-12-19T01:00:00.000Z'),
        ('n4', 'task_published', NULL, 't1', 'タスク', NULL, 10, NULL, '${T}', '${T}'),
        ('n5', 'rejected', 'u3', 't1', 'タスク', NULL, NULL, 'u2', '${T}', '${T}'),
        ('n6', 'removed', 'u1', 't1', 'タスク', NULL, NULL, 'u2', '${T}', '${T}'),
        ('n7', 'announcement', NULL, NULL, '消すお知らせ', '本文', NULL, 'u2', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notification_reads (user_id, notification_id, read_at) VALUES
        ('u1', 'n3', '${T}'),
        ('u2', 'n4', '${T}'),
        ('u3', 'n5', '${T}')`,
    ),
  ]);
  await db.prepare("DELETE FROM notifications WHERE id = 'n7'").run();

  before = await dumpRows();
  sequenceBefore = await notificationSequence();
  unreadBefore = await unreadCounts();
  expect(await all("PRAGMA foreign_key_check")).toEqual([]);

  // 0012 だけを流す（0012 までを渡す。適用済みのものは d1_migrations に記録されているので流れない）
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
  after = await dumpRows();
  sequenceAfter = await notificationSequence();
  unreadAfter = await unreadCounts();
});

describe("行が入った DB に 0012 を流す", () => {
  test("0012 が適用済みとして記録される", async () => {
    const rows = await all<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    expect(rows.map((r) => r.name)).toContain("0012_notifications_encounter_granted.sql");
  });

  test("全テーブルの全行の全列が前と同じ（既読の行も消えていない）", () => {
    // 入れた行がそのまま読めていることを先に確かめる（比べる元が空だと、空どうしで一致してしまう）
    expect(before.users).toHaveLength(3);
    expect(before.encounters).toHaveLength(1);
    expect(before.notifications).toHaveLength(6);
    expect(before.notification_reads).toHaveLength(3);
    expect(after).toEqual(before);
  });

  test("未読の件数が前と同じ", () => {
    // u1: n2・n4・n6 が未読（n1 は境界の内、n3 は既読）。u2: n3 が未読（n4 は既読）。u3: n3・n4 が未読（n5 は既読）
    expect(unreadBefore).toEqual({ u1: 3, u2: 1, u3: 2 });
    expect(unreadAfter).toEqual(unreadBefore);
  });

  test("seq の続き番号が保たれ、消した通知の番号が使い回されない", async () => {
    expect(sequenceBefore).toEqual([7]);
    expect(sequenceAfter).toEqual([7]);
    await db
      .prepare(
        `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at)
         VALUES ('n8', 'announcement', NULL, NULL, '新しいお知らせ', '本文', NULL, 'u2', '${T}', '${T}')`,
      )
      .run();
    const [row] = await all<{ seq: number }>("SELECT seq FROM notifications WHERE id = 'n8'");
    expect(row?.seq).toBe(8);
  });

  test("外部キーの違反が無く、既読の行は作り直した notifications を参照し、__new_ の名前が残っていない", async () => {
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
    const fks = (
      await all<{ table: string; from: string; on_delete: string }>(
        "PRAGMA foreign_key_list(notification_reads)",
      )
    )
      .map(({ table, from, on_delete }) => `${from}->${table}:${on_delete}`)
      .sort();
    expect(fks).toEqual(["notification_id->notifications:CASCADE", "user_id->users:CASCADE"]);
    const notificationFks = (
      await all<{ table: string; from: string; on_delete: string }>(
        "PRAGMA foreign_key_list(notifications)",
      )
    )
      .map(({ table, from, on_delete }) => `${from}->${table}:${on_delete}`)
      .sort();
    expect(notificationFks).toEqual([
      "created_by->users:SET NULL",
      "recipient_id->users:CASCADE",
      "task_id->tasks:CASCADE",
    ]);
    const leftovers = await all(
      "SELECT name FROM sqlite_master WHERE name LIKE '%\\_\\_new\\_%' ESCAPE '\\' OR sql LIKE '%\\_\\_new\\_%' ESCAPE '\\'",
    );
    expect(leftovers).toEqual([]);
  });

  test("索引が全部ある", async () => {
    const rows = await all<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('notifications', 'notification_reads') AND name NOT LIKE 'sqlite_%' ORDER BY name",
    );
    expect(rows.map((r) => r.name)).toEqual([
      "notification_reads_notification_id_idx",
      "notifications_id_unique",
      "notifications_recipient_seq_idx",
      "notifications_task_id_idx",
    ]);
  });

  test("encounter_granted を入れられ、決まり（宛先あり・タスクなし・1 点以上）に合わない行は CHECK で断る", async () => {
    await db
      .prepare(
        `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at)
         VALUES ('g1', 'encounter_granted', 'u1', NULL, 'すもも', NULL, 10, 'u2', '${T}', '${T}')`,
      )
      .run();
    const bad = [
      // タスクに結び付いている
      `('g2', 'encounter_granted', 'u1', 't1', 'すもも', NULL, 10, 'u2', '${T}', '${T}')`,
      // 宛先がない
      `('g3', 'encounter_granted', NULL, NULL, 'すもも', NULL, 10, 'u2', '${T}', '${T}')`,
      // 点数がない・0
      `('g4', 'encounter_granted', 'u1', NULL, 'すもも', NULL, NULL, 'u2', '${T}', '${T}')`,
      `('g5', 'encounter_granted', 'u1', NULL, 'すもも', NULL, 0, 'u2', '${T}', '${T}')`,
      // 本文がある
      `('g6', 'encounter_granted', 'u1', NULL, 'すもも', '本文', 10, 'u2', '${T}', '${T}')`,
    ];
    for (const values of bad) {
      await expect(
        db
          .prepare(
            `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at) VALUES ${values}`,
          )
          .run(),
      ).rejects.toThrow(/notifications_kind_fields/);
    }
    // 作り直した表でも、名前の長さの CHECK が効く（名前を変えたあとも列を参照できる）
    await expect(
      db
        .prepare(
          `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at)
           VALUES ('g7', 'encounter_granted', 'u1', NULL, '${"あ".repeat(51)}', NULL, 10, 'u2', '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/notifications_title_length/);
    await expect(
      db
        .prepare(
          `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at)
           VALUES ('g8', 'unknown', 'u1', NULL, 'x', NULL, 10, 'u2', '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/notifications_kind_values/);
  });

  test("通知を消すと既読の行も消える（cascade が作り直したあとも効く）", async () => {
    await db.prepare("DELETE FROM notifications WHERE id = 'n3'").run();
    const rows = await all("SELECT * FROM notification_reads WHERE notification_id = 'n3'");
    expect(rows).toEqual([]);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });
});

describe("空の DB に 0000〜0012 を順に流す（テストの準備が env.DB に流したもの）", () => {
  test("0012 まで適用済みとして記録され、外部キーの違反が無い", async () => {
    const rows = (
      await env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{
        name: string;
      }>()
    ).results;
    expect(rows.map((r) => r.name)).toContain("0012_notifications_encounter_granted.sql");
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  });
});
