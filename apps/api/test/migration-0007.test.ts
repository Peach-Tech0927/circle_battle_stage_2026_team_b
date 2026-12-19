import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import { app } from "../src/index";

// 行が入った DB に 0007_tasks_closes_at_check（tasks.closes_at の形式の CHECK を足すための作り直し）を流したときのテスト。
// 0007 は tasks だけでなく、tasks を参照する progress と、progress を参照する point_entries（自己参照あり）も作り直す。
// migration-0004.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0006 まで流す → 行を入れる → 0007 を流す。

const db = env.MIGRATION_DB;
const DAY = 24 * 60 * 60 * 1000;
const T = new Date().toISOString();
/** 締め切りはいまからの相対にする（固定の未来日はすぐ過去になる） */
const FUTURE = new Date(Date.now() + 7 * DAY).toISOString();
const PAST = new Date(Date.now() - 7 * DAY).toISOString();
const SESSION_EXPIRES = Math.floor(Date.now() / 1000) + 60 * 60;

const TABLES = ["users", "sessions", "tasks", "progress", "point_entries"] as const;

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

/** 全テーブルの全列を、id の順に読む */
async function dumpRows() {
  const rows: Record<string, unknown[]> = {};
  for (const table of TABLES) rows[table] = await all(`SELECT * FROM ${table} ORDER BY id`);
  return rows;
}

type SchemaRow = { type: string; name: string; tbl_name: string; sql: string | null };

/** テーブル・索引の定義。マイグレーションの記録用の表と、D1 の内部の表は除く */
const dumpSchema = () =>
  all<SchemaRow>(
    "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name NOT IN ('d1_migrations', 'sqlite_sequence') AND tbl_name NOT LIKE '_cf_%' ORDER BY type, name",
  );

/**
 * テーブルの CREATE 文を比べられる形にする。作り直すと、SQLite が保存する文の引用符・空白と、
 * CHECK の中の「表の名前.列」の書き方（0007 では表の名前を付けない。0007 の SQL の注意書きの 3）が変わるので、それをならす
 */
const normalizeTableSql = (table: string, sql: string | null) =>
  (sql ?? "").replaceAll(/["`\s]/g, "").replaceAll(`${table}.`, "");

/** 0007 で tasks に足す CHECK（正規化したあとの形） */
const CLOSES_AT_CHECK = normalizeTableSql(
  "tasks",
  `,CONSTRAINT "tasks_closes_at_format" CHECK("closes_at" is null or (typeof("closes_at") = 'text' and length(cast("closes_at" as blob)) = 24 and substr("closes_at", 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' and substr("closes_at", 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' and substr("closes_at", 20) GLOB '.[0-9][0-9][0-9]Z'))`,
);

/** 0007 を流す前に保存した値 */
let rowsBefore: Record<string, unknown[]>;
let schemaBefore: SchemaRow[];
/** 0007 を流した直後に保存した値。あとのテストが行を足す前の状態で比べる */
let rowsAfter: Record<string, unknown[]>;
let schemaAfter: SchemaRow[];
/** ログイン中の Cookie。sessions.id には SHA-256 を入れる（src/auth/session.ts） */
const memberToken = randomToken();
const adminToken = randomToken();

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0007_"));
  expect(index).toBeGreaterThan(0);
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index));

  await db.batch([
    db.prepare(
      `INSERT INTO users (id, github_id, github_username, name, avatar_url, is_admin, disabled_at, created_at, updated_at) VALUES
        ('u1', 1, 'member', '桃', 'https://example.com/a.png', 0, NULL, '${T}', '${T}'),
        ('u2', 2, 'admin', NULL, NULL, 1, NULL, '${T}', '${T}'),
        ('u3', 3, 'disabled', 'きび', NULL, 0, '${T}', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO sessions (id, user_id, expires_at, created_at) VALUES
        ('${await sha256Hex(memberToken)}', 'u1', ${SESSION_EXPIRES}, '${T}'),
        ('${await sha256Hex(adminToken)}', 'u2', ${SESSION_EXPIRES}, '${T}')`,
    ),
    db.prepare(
      `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, created_by, status, capacity, closes_at, type) VALUES
        ('t1', '締め切りあり', '説明', 10, '${T}', '${T}', 'u2', 'open', 3, '${FUTURE}', 'contribution'),
        ('t2', '締め切りなし', '説明', 20, '${T}', '${T}', NULL, 'closed', NULL, NULL, 'real'),
        ('t3', '成長', '説明', 5, '${T}', '${T}', 'u2', 'open', NULL, NULL, 'growth'),
        ('t4', '締め切り済み', '説明', 30, '${T}', '${T}', 'u2', 'open', 5, '${PAST}', 'contribution')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'in_progress', NULL, '${T}', '${T}'),
        ('p2', 't1', 'u3', 'submitted', NULL, '${T}', '${T}'),
        ('p3', 't2', 'u1', 'completed', NULL, '${T}', '${T}'),
        ('p4', 't2', 'u3', 'released', 'member', '${T}', '${T}'),
        ('p5', 't3', 'u1', 'completed', NULL, '${T}', '${T}'),
        ('p6', 't3', 'u3', 'released', 'admin', '${T}', '${T}'),
        ('p7', 't4', 'u2', 'submitted', NULL, '${T}', '${T}')`,
    ),
    // 付与 → 取り消し（自己参照）→ 再付与。取り消しの行の id を付与より前の並びにして、写す順番に頼らないことも確かめる
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, reverses_entry_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e2', 'u1', 20, 'task', 'p3', NULL, '締め切りなし', 'grant:p3:1', 'u2', '${T}'),
        ('e1', 'u1', -20, 'reversal', 'p3', 'e2', '締め切りなし', 'reverse:e2', 'u2', '${T}'),
        ('e3', 'u1', 20, 'task', 'p3', NULL, '締め切りなし', 'grant:p3:2', NULL, '${T}'),
        ('e4', 'u1', 5, 'task', 'p5', NULL, '成長', 'grant:p5:1', 'u2', '${T}'),
        ('e5', 'u3', 7, 'adjustment', NULL, NULL, '', 'adjust:1', 'u2', '${T}')`,
    ),
  ]);

  rowsBefore = await dumpRows();
  schemaBefore = await dumpSchema();
  expect(await all("PRAGMA foreign_key_check")).toEqual([]);

  // 0007 だけを流す（0007 までを渡す。適用済みのものは d1_migrations に記録されているので流れない）。
  // 0008 以降も一緒に流すと、あとのマイグレーションの変更まで比べてしまうので、0007 の直後の状態を保存してから残りを流す
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
  rowsAfter = await dumpRows();
  schemaAfter = await dumpSchema();
  // API の流れのテストは最新の表で動かすので、残りのマイグレーションも流しておく
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
});

describe("行が入った DB に 0007 を流す", () => {
  test("0007 が適用済みとして記録される", async () => {
    const rows = await all<{ name: string }>("SELECT name FROM d1_migrations ORDER BY id");
    expect(rows.map((r) => r.name)).toContain("0007_tasks_closes_at_check.sql");
  });

  test("全テーブルの全列が、流す前と同じ（1 行も減らず、値も変わらない）", async () => {
    // 入れた行がそのまま読めていることを先に確かめる（比べる元が空だと、空どうしで一致してしまう）
    expect(rowsBefore.users).toHaveLength(3);
    expect(rowsBefore.sessions).toHaveLength(2);
    expect(rowsBefore.tasks).toHaveLength(4);
    expect(rowsBefore.progress).toHaveLength(7);
    expect(rowsBefore.point_entries).toHaveLength(5);
    expect(rowsAfter).toEqual(rowsBefore);
  });

  test("外部キーの違反がない", async () => {
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("外部キーの参照先と ON DELETE が変わらない（作り直し用の __new_ の名前が残っていない）", async () => {
    const fksOf = async (table: string) =>
      (
        await all<{ table: string; from: string; on_delete: string }>(
          `PRAGMA foreign_key_list(${table})`,
        )
      )
        .map(({ table: to, from, on_delete }) => `${from}->${to}:${on_delete}`)
        .sort();
    expect(await fksOf("tasks")).toEqual(["created_by->users:SET NULL"]);
    expect(await fksOf("progress")).toEqual(["task_id->tasks:RESTRICT", "user_id->users:RESTRICT"]);
    expect(await fksOf("point_entries")).toEqual([
      "created_by->users:SET NULL",
      // 0011 で足した外部キー。このテストは beforeAll の最後で残りのマイグレーションも流すので、ここに出る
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

  test("テーブルと索引の定義が、tasks の CHECK が 1 つ増えたほかは流す前と同じ", async () => {
    // 同じテーブル・索引（自動で作られる sqlite_autoindex を含む）がそろっている
    expect(schemaAfter.map(({ type, name, tbl_name }) => ({ type, name, tbl_name }))).toEqual(
      schemaBefore.map(({ type, name, tbl_name }) => ({ type, name, tbl_name })),
    );
    // 索引は CREATE INDEX の文まで同じ（部分一意索引の WHERE も含む）
    const indexes = (rows: SchemaRow[]) =>
      rows.filter((r) => r.type === "index").map(({ name, sql }) => ({ name, sql }));
    expect(indexes(schemaAfter)).toEqual(indexes(schemaBefore));
    expect(indexes(schemaAfter).map((r) => r.name)).toEqual(
      expect.arrayContaining([
        "progress_active_task_user_unique",
        "progress_task_id_idx",
        "progress_user_active_created_at_id_idx",
        "point_entries_dedupe_key_unique",
        "point_entries_reverses_entry_id_unique",
        "point_entries_created_at_id_idx",
        "point_entries_user_id_created_at_id_idx",
        "point_entries_progress_id_idx",
      ]),
    );
    // テーブルの定義（列・外部キー・CHECK）は、tasks に CHECK が 1 つ増えたことだけが違う
    const tableSql = (rows: SchemaRow[], name: string) =>
      normalizeTableSql(name, rows.find((r) => r.type === "table" && r.name === name)?.sql ?? null);
    for (const name of ["users", "sessions", "progress", "point_entries"]) {
      expect(tableSql(schemaAfter, name)).toBe(tableSql(schemaBefore, name));
    }
    const tasksBefore = tableSql(schemaBefore, "tasks");
    expect(tasksBefore).not.toContain("tasks_closes_at_format");
    expect(tableSql(schemaAfter, "tasks")).toBe(`${tasksBefore.slice(0, -1)}${CLOSES_AT_CHECK})`);
  });
});

describe("流したあとの CHECK と制約", () => {
  const insertTask = (id: string, closesAt: string | null) =>
    db
      .prepare(
        `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, closes_at, type) VALUES (?, '題', '説明', 1, ?, ?, ?, 'contribution')`,
      )
      .bind(id, T, T, closesAt)
      .run();

  test.each([
    ["ミリ秒なし", "2027-01-01T00:00:00Z"],
    ["ミリ秒が 6 桁", "2027-01-01T00:00:00.000000Z"],
    ["オフセット付き", "2027-01-01T09:00:00.000+09:00"],
    ["Z がない", "2027-01-01T00:00:00.000"],
    ["小文字の z", "2027-01-01T00:00:00.000z"],
    ["T の代わりに空白", "2027-01-01 00:00:00.000Z"],
    ["日付だけ", "2027-01-01"],
    ["数字でない文字", "2027-0a-01T00:00:00.000Z"],
    [". の代わりに別の文字", "2027-01-01T00:00:00,000Z"],
    ["長さは 24 のまま時刻の区切りだけ違う", "2027-01-01T00-00:00.000Z"],
    ["末尾に余計な文字", "2027-01-01T00:00:00.000Z "],
    ["空文字", ""],
  ])("形式の違う締め切り（%s）の INSERT は断られる", async (_, closesAt) => {
    await expect(insertTask(crypto.randomUUID(), closesAt)).rejects.toThrow(
      /tasks_closes_at_format/,
    );
  });

  // 文字列ではなく SQL の式で作る値。API は zod が断るが、SQL を直接流すと入りうる
  test.each([
    // 正しい形の文字列と同じバイト列の BLOB。BLOB はどの文字列よりも大きく比べられ、締め切りが来ない扱いになる
    ["同じバイト列の BLOB", "x'323032372d30312d30315430303a30303a30302e3030305a'"],
    // length() は NUL の手前までしか数えないので 24 になるが、バイト数は 29
    ["NUL を含む文字列", "'2027-01-01T00:00:00.000Z' || char(0) || 'junk'"],
  ])("形式の違う締め切り（%s）は INSERT も UPDATE も断られる", async (_, expr) => {
    await expect(
      db
        .prepare(
          `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, closes_at, type) VALUES (?, '題', '説明', 1, ?, ?, ${expr}, 'contribution')`,
        )
        .bind(crypto.randomUUID(), T, T)
        .run(),
    ).rejects.toThrow(/tasks_closes_at_format/);
    await expect(
      db.prepare(`UPDATE tasks SET closes_at = ${expr} WHERE id = 't1'`).run(),
    ).rejects.toThrow(/tasks_closes_at_format/);
    expect(
      (await all("SELECT closes_at, typeof(closes_at) AS type FROM tasks WHERE id = 't1'"))[0],
    ).toEqual({
      closes_at: FUTURE,
      type: "text",
    });
  });

  test("ミリ秒付きの UTC と null の締め切りは入る", async () => {
    await insertTask("t-ok-1", FUTURE);
    await insertTask("t-ok-2", null);
    const rows = await all("SELECT id, closes_at FROM tasks WHERE id LIKE 't-ok-%' ORDER BY id");
    expect(rows).toEqual([
      { id: "t-ok-1", closes_at: FUTURE },
      { id: "t-ok-2", closes_at: null },
    ]);
  });

  test("形式の違う締め切りへの UPDATE は断られ、正しい形式と null への UPDATE は通る", async () => {
    await expect(
      db.prepare("UPDATE tasks SET closes_at = '2027-01-01T00:00:00Z' WHERE id = 't2'").run(),
    ).rejects.toThrow(/tasks_closes_at_format/);
    expect((await all("SELECT closes_at FROM tasks WHERE id = 't2'"))[0]).toEqual({
      closes_at: null,
    });
    await db.prepare("UPDATE tasks SET closes_at = ? WHERE id = 't2'").bind(FUTURE).run();
    await db.prepare("UPDATE tasks SET closes_at = NULL WHERE id = 't2'").run();
    expect((await all("SELECT closes_at FROM tasks WHERE id = 't2'"))[0]).toEqual({
      closes_at: null,
    });
  });

  test("tasks のほかの CHECK も効く", async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at, capacity, type) VALUES ('t-g', 'g', '説明', 1, '${T}', '${T}', 3, 'growth')`,
        )
        .run(),
    ).rejects.toThrow(/tasks_growth_unlimited/);
    await expect(
      db
        .prepare(
          `INSERT INTO tasks (id, title, description, reward_points, created_at, updated_at) VALUES ('t-r', '題', '説明', 0, '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/tasks_reward_points_range/);
  });

  test("progress の部分一意索引と CHECK が効く", async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES ('p-dup', 't1', 'u1', 'submitted', '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: progress\.task_id, progress\.user_id/);
    await expect(
      db
        .prepare(
          `INSERT INTO progress (id, task_id, user_id, status, created_at, updated_at) VALUES ('p-bad', 't3', 'u2', 'released', '${T}', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/progress_released_reason/);
  });

  test("台帳の一意制約（二重の取り消し・同じ鍵）と CHECK が効く", async () => {
    await expect(
      db
        .prepare(
          `INSERT INTO point_entries (id, user_id, points, reason, progress_id, reverses_entry_id, task_title, dedupe_key, created_at) VALUES ('e-dup', 'u1', -20, 'reversal', 'p3', 'e2', '締め切りなし', 'reverse:e2:again', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: point_entries\.reverses_entry_id/);
    await expect(
      db
        .prepare(
          `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_at) VALUES ('e-key', 'u1', 5, 'task', 'p5', '成長', 'grant:p5:1', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/UNIQUE constraint failed: point_entries\.dedupe_key/);
    await expect(
      db
        .prepare(
          `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_at) VALUES ('e-neg', 'u1', -5, 'task', 'p5', '成長', 'grant:p5:9', '${T}')`,
        )
        .run(),
    ).rejects.toThrow(/point_entries_reason_fields/);
  });

  test("参照されている行は消せない（restrict が効く）", async () => {
    await expect(db.prepare("DELETE FROM tasks WHERE id = 't1'").run()).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(db.prepare("DELETE FROM progress WHERE id = 'p3'").run()).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    await expect(db.prepare("DELETE FROM point_entries WHERE id = 'e2'").run()).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });
});

describe("流したあとも API の流れが動く", () => {
  // API が使う DB を、マイグレーションを流した MIGRATION_DB に差し替える
  const call = (method: string, path: string, token: string, body?: unknown) =>
    app.request(
      path,
      {
        method,
        headers: {
          Cookie: `session=${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { ...env, DB: db },
    );

  test("作成 → 参加 → 判定の依頼 → 承認 → 取り消し → 再承認 → 締め切りの編集", async () => {
    const created = await call("POST", "/api/admin/tasks", adminToken, {
      title: "移行後のタスク",
      description: "説明",
      rewardPoints: 15,
      status: "open",
      capacity: 2,
      closesAt: FUTURE,
      type: "contribution",
    });
    expect(created.status).toBe(201);
    const task = (await created.json()) as { id: string; closesAt: string };
    expect(task.closesAt).toBe(FUTURE);

    const joined = await call("POST", `/api/tasks/${task.id}/participation`, memberToken);
    expect(joined.status).toBe(201);
    const progressRow = (await joined.json()) as { id: string };
    expect(
      (await call("POST", `/api/tasks/${task.id}/participation/submission`, memberToken)).status,
    ).toBe(200);

    const approved = await call(
      "POST",
      `/api/admin/progress/${progressRow.id}/approve`,
      adminToken,
    );
    expect(approved.status).toBe(200);
    const { entry } = (await approved.json()) as { entry: { id: string } };

    expect(
      (await call("POST", `/api/admin/point-entries/${entry.id}/reverse`, adminToken)).status,
    ).toBe(200);
    expect(
      (await call("POST", `/api/admin/progress/${progressRow.id}/approve`, adminToken)).status,
    ).toBe(200);

    const entries = await all<{ points: number; reason: string; dedupe_key: string }>(
      `SELECT points, reason, dedupe_key FROM point_entries WHERE progress_id = '${progressRow.id}' ORDER BY dedupe_key`,
    );
    expect(entries).toEqual([
      { points: 15, reason: "task", dedupe_key: `grant:${progressRow.id}:1` },
      { points: 15, reason: "task", dedupe_key: `grant:${progressRow.id}:2` },
      { points: -15, reason: "reversal", dedupe_key: `reverse:${entry.id}` },
    ]);

    const later = new Date(Date.now() + 14 * DAY).toISOString();
    const edited = await call("PATCH", `/api/admin/tasks/${task.id}`, adminToken, {
      closesAt: later,
    });
    expect(edited.status).toBe(200);
    expect((await all(`SELECT closes_at FROM tasks WHERE id = '${task.id}'`))[0]).toEqual({
      closes_at: later,
    });
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("移行前からある参加の記録を辞退できる", async () => {
    const res = await call("DELETE", "/api/tasks/t1/participation", memberToken);
    expect(res.status).toBe(200);
    expect((await all("SELECT status, released_reason FROM progress WHERE id = 'p1'"))[0]).toEqual({
      status: "released",
      released_reason: "member",
    });
  });
});
