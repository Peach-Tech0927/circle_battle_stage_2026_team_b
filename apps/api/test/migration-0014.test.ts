import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, test } from "vitest";

// 行が入った DB に 0014_submission_methods（tasks.submission_method の追加と、submissions の作成）を流したときのテスト。
// migration-0008.test.ts と同じく、マイグレーションを自動では流さない MIGRATION_DB に、0013 まで流す → 行を入れる → 0014 を流す。
// 0014 は tasks を作り直さず ADD COLUMN で足すので、tasks を参照する通知（CASCADE）と、通知を参照する既読も消えない

const db = env.MIGRATION_DB;
const T = new Date().toISOString();

const all = async <R = Record<string, unknown>>(sql: string) =>
  (await db.prepare(sql).all<R>()).results;

/** 0014 を流す前の行。表ごとに、全部の行を並べておく */
const before: Record<string, Record<string, unknown>[]> = {};
const TABLES = ["tasks", "progress", "point_entries", "notifications", "notification_reads"];
let tasksSqlBefore = "";
let indexesBefore: Record<string, unknown>[] = [];

const indexes = () =>
  all("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' ORDER BY name");

beforeAll(async () => {
  const index = env.TEST_MIGRATIONS.findIndex((m) => m.name.startsWith("0014_"));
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
        ('t1', '部室の掃除', '説明', 10, '${T}', '${T}', 'u2', 'open', 'contribution'),
        ('t2', '自己紹介', '説明', 20, '${T}', '${T}', 'u2', 'open', 'growth')`,
    ),
    db.prepare(
      `INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at) VALUES
        ('p1', 't1', 'u1', 'completed', NULL, '${T}', '${T}'),
        ('p2', 't2', 'u1', 'submitted', NULL, '${T}', '${T}'),
        ('p3', 't2', 'u2', 'released', 'member', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO point_entries (id, user_id, points, reason, progress_id, task_title, dedupe_key, created_by, created_at) VALUES
        ('e1', 'u1', 10, 'task', 'p1', '部室の掃除', 'grant:p1:1', 'u2', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notifications (id, kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at) VALUES
        ('n1', 'task_published', NULL, 't1', '部室の掃除', NULL, 10, 'u2', '${T}', '${T}'),
        ('n2', 'approved', 'u1', 't1', '部室の掃除', NULL, 10, 'u2', '${T}', '${T}'),
        ('n3', 'announcement', NULL, NULL, 'お知らせ', '本文', NULL, 'u2', '${T}', '${T}')`,
    ),
    db.prepare(
      `INSERT INTO notification_reads (user_id, notification_id, read_at) VALUES
        ('u1', 'n1', '${T}'),
        ('u1', 'n2', '${T}')`,
    ),
  ]);
  for (const table of TABLES) {
    before[table] = await all(`SELECT * FROM ${table} ORDER BY rowid`);
  }
  tasksSqlBefore =
    (await all<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'tasks'"))[0]?.sql ??
    "";
  indexesBefore = await indexes();

  // 0014 までだけを渡す（0015 以降の変更に、このファイルの比べ方が左右されないように）
  await applyD1Migrations(db, env.TEST_MIGRATIONS.slice(0, index + 1));
});

describe("行が入った DB に 0014 を流す", () => {
  test("既存のタスクは残り、submission_method は discord になる", async () => {
    expect(await all("SELECT * FROM tasks ORDER BY rowid")).toEqual(
      before.tasks!.map((row) => ({ ...row, submission_method: "discord" })),
    );
  });

  test("進捗・台帳・通知・既読の行は 1 行も減らず、中身も変わらない", async () => {
    for (const table of ["progress", "point_entries", "notifications", "notification_reads"]) {
      expect(await all(`SELECT * FROM ${table} ORDER BY rowid`)).toEqual(before[table]);
    }
    expect(before.notifications).toHaveLength(3);
    expect(before.notification_reads).toHaveLength(2);
  });

  test("tasks は作り直されず（元の定義に列が足されるだけ）、索引も変わらない。外部キーの違反がない", async () => {
    const tasksSql =
      (await all<{ sql: string }>("SELECT sql FROM sqlite_master WHERE name = 'tasks'"))[0]?.sql ??
      "";
    // ADD COLUMN は、元の CREATE TABLE の最後の列のあとに列の定義を差し込む。差し込んだ部分を除けば元の定義と同じ
    expect(tasksSql).toContain('CONSTRAINT "tasks_submission_method_growth"');
    expect(tasksSql.replace(/, `submission_method`[^\n]*?'discord'\)(?=,\n)/, "")).toBe(
      tasksSqlBefore,
    );
    const columns = await all<{ name: string }>("PRAGMA table_info(tasks)");
    expect(columns.at(-1)?.name).toBe("submission_method");
    const after = await indexes();
    expect(
      after.filter(
        (row) =>
          !["submissions", "submission_images", "quizzes", "quiz_attempts"].includes(
            String(row.tbl_name),
          ),
      ),
    ).toEqual(indexesBefore);
    expect(await all("PRAGMA foreign_key_check")).toEqual([]);
  });

  test("submissions は空で作られる", async () => {
    expect(await all("SELECT * FROM submissions")).toEqual([]);
  });

  test("CHECK tasks_submission_method_values: 3 つのほかの値は入らない", async () => {
    await expect(
      db.prepare("UPDATE tasks SET submission_method = 'email' WHERE id = 't2'").run(),
    ).rejects.toThrow(/tasks_submission_method_values/);
  });

  test("CHECK tasks_submission_method_growth: 成長タスクだけが discord 以外を持てる", async () => {
    await db.prepare("UPDATE tasks SET submission_method = 'site' WHERE id = 't2'").run();
    await db.prepare("UPDATE tasks SET submission_method = 'quiz' WHERE id = 't2'").run();
    await expect(
      db.prepare("UPDATE tasks SET submission_method = 'site' WHERE id = 't1'").run(),
    ).rejects.toThrow(/tasks_submission_method_growth/);
    // site のまま種類を貢献タスクに変えることもできない
    await expect(
      db.prepare("UPDATE tasks SET type = 'contribution' WHERE id = 't2'").run(),
    ).rejects.toThrow(/tasks_submission_method_growth/);
  });

  test("CHECK submissions: 本文は 1〜3000 文字、版は 1 以上の整数", async () => {
    const insert = (progressId: string, body: string, revision: unknown = 1) =>
      db
        .prepare(
          "INSERT INTO submissions (progress_id, body, revision, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)",
        )
        .bind(progressId, body, revision, T)
        .run();
    await expect(insert("p2", "")).rejects.toThrow(/submissions_body_length/);
    await expect(insert("p2", "あ".repeat(3001))).rejects.toThrow(/submissions_body_length/);
    await expect(insert("p2", "内容", 0)).rejects.toThrow(/submissions_revision_positive/);
    await expect(insert("p2", "内容", 1.5)).rejects.toThrow(/submissions_revision_positive/);
    await insert("p2", "あ".repeat(3000));
  });

  test("外部キー: ない進捗には入らず、進捗を消すと提出物も消える", async () => {
    await expect(
      db
        .prepare(
          "INSERT INTO submissions (progress_id, body, created_at, updated_at) VALUES ('none', '内容', ?1, ?1)",
        )
        .bind(T)
        .run(),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await db
      .prepare(
        "INSERT INTO submissions (progress_id, body, created_at, updated_at) VALUES ('p3', '内容', ?1, ?1)",
      )
      .bind(T)
      .run();
    await db.prepare("DELETE FROM progress WHERE id = 'p3'").run();
    expect(await all("SELECT * FROM submissions WHERE progress_id = 'p3'")).toEqual([]);
  });
});
