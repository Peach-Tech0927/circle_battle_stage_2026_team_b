import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";

// DB の制約（CHECK・一意・外部キー）のテスト。API を通さず、SQL で直接書き込んで確かめる。
// D1 は同じファイルの中で共有されるので、ID や一意の値は毎回 crypto.randomUUID() で作る。

const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

/** SQL を 1 文流す */
const run = (sql: string, ...params: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...params)
    .run();

/** 1 行だけ読む */
const first = <T>(sql: string, ...params: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...params)
    .first<T>();

/** GitHub の数値 ID は UNIQUE なので、helpers.ts の login() とぶつからない大きな値から増やす */
let nextGithubId = 1_000_000;

async function insertUser({ isAdmin = false } = {}) {
  const id = newId();
  const githubId = nextGithubId++;
  await run(
    "INSERT INTO users (id, github_id, github_username, is_admin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
    id,
    githubId,
    `user-${githubId}`,
    isAdmin ? 1 : 0,
    now(),
    now(),
  );
  return id;
}

type TaskValues = { type?: string; capacity?: number | null; closesAt?: string | null };

/** タスクを 1 件作る。type を渡さないときは、列ごと省いて既定値を使う */
async function insertTask({ type, capacity = null, closesAt = null }: TaskValues = {}) {
  const id = newId();
  const columns = [
    "id",
    "title",
    "description",
    "reward_points",
    "created_at",
    "updated_at",
    "capacity",
    "closes_at",
  ];
  const values: unknown[] = [id, "タスク", "説明", 10, now(), now(), capacity, closesAt];
  if (type !== undefined) {
    columns.push("type");
    values.push(type);
  }
  await run(
    `INSERT INTO tasks (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    ...values,
  );
  return id;
}

async function insertProgress(
  taskId: string,
  userId: string,
  status = "in_progress",
  releasedReason: string | null = null,
) {
  const id = newId();
  await run(
    "INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    taskId,
    userId,
    status,
    releasedReason,
    now(),
    now(),
  );
  return id;
}

type EntryValues = {
  id?: string;
  userId: string;
  points: unknown;
  reason: string;
  progressId: string | null;
  encounterId?: string | null;
  reversesEntryId?: string | null;
  taskTitle?: string;
  dedupeKey?: string;
  createdBy?: string | null;
};

async function insertEntry(entry: EntryValues) {
  const id = entry.id ?? newId();
  await run(
    "INSERT INTO point_entries (id, user_id, points, reason, progress_id, encounter_id, reverses_entry_id, task_title, dedupe_key, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    entry.userId,
    entry.points,
    entry.reason,
    entry.progressId,
    entry.encounterId ?? null,
    entry.reversesEntryId ?? null,
    entry.taskTitle ?? "タスク",
    entry.dedupeKey ?? `test:${newId()}`,
    entry.createdBy ?? null,
    now(),
  );
  return id;
}

/** 付与の行を 1 件作れる状態（メンバー・運営・タスク・承認待ちの進捗）を用意する */
async function setupGrantable() {
  const userId = await insertUser();
  const adminId = await insertUser({ isAdmin: true });
  const taskId = await insertTask();
  const progressId = await insertProgress(taskId, userId, "submitted");
  return { userId, adminId, taskId, progressId };
}

describe("progress", () => {
  test("外れたあとの再参加は入る", async () => {
    const userId = await insertUser();
    const taskId = await insertTask();
    await insertProgress(taskId, userId, "released", "member");
    await expect(insertProgress(taskId, userId)).resolves.toEqual(expect.any(String));
  });

  test("同じタスクへの二重参加は断る", async () => {
    const userId = await insertUser();
    const taskId = await insertTask();
    await insertProgress(taskId, userId);
    await expect(insertProgress(taskId, userId, "submitted")).rejects.toThrow(
      /UNIQUE constraint failed: progress\.task_id, progress\.user_id/,
    );
  });

  test("released で理由がないものは断る", async () => {
    const userId = await insertUser();
    const taskId = await insertTask();
    await expect(insertProgress(taskId, userId, "released", null)).rejects.toThrow(
      /progress_released_reason/,
    );
  });
});

describe("point_entries", () => {
  test("付与 → 取り消し → 再付与の 3 行は入る", async () => {
    const { userId, adminId, progressId } = await setupGrantable();
    const grantId = await insertEntry({
      userId,
      points: 10,
      reason: "task",
      progressId,
      dedupeKey: `grant:${progressId}:1`,
      createdBy: adminId,
    });
    await insertEntry({
      userId,
      points: -10,
      reason: "reversal",
      progressId,
      reversesEntryId: grantId,
      dedupeKey: `reverse:${grantId}`,
      createdBy: adminId,
    });
    await insertEntry({
      userId,
      points: 10,
      reason: "task",
      progressId,
      dedupeKey: `grant:${progressId}:2`,
      createdBy: adminId,
    });

    const total = await first<{ count: number; sum: number }>(
      "SELECT count(*) AS count, sum(points) AS sum FROM point_entries WHERE progress_id = ?",
      progressId,
    );
    expect(total).toEqual({ count: 3, sum: 10 });
  });

  test("同じ付与の二重取り消しは断る", async () => {
    const { userId, progressId } = await setupGrantable();
    const grantId = await insertEntry({ userId, points: 10, reason: "task", progressId });
    const reversal = {
      userId,
      points: -10,
      reason: "reversal",
      progressId,
      reversesEntryId: grantId,
    };
    await insertEntry(reversal);
    // dedupe_key は別の値にして、reverses_entry_id の一意で断られることを確かめる
    await expect(insertEntry(reversal)).rejects.toThrow(
      /UNIQUE constraint failed: point_entries\.reverses_entry_id/,
    );
  });

  test("dedupe_key の重複は断る", async () => {
    const { userId, progressId } = await setupGrantable();
    const dedupeKey = `grant:${progressId}:1`;
    await insertEntry({ userId, points: 10, reason: "task", progressId, dedupeKey });
    await expect(
      insertEntry({ userId, points: 10, reason: "task", progressId, dedupeKey }),
    ).rejects.toThrow(/UNIQUE constraint failed: point_entries\.dedupe_key/);
  });

  describe("理由ごとの決まりに合わない行は断る", () => {
    const cases: [string, (ids: Awaited<ReturnType<typeof setupGrantable>>) => EntryValues][] = [
      [
        "task で 0 点",
        (s) => ({ userId: s.userId, points: 0, reason: "task", progressId: s.progressId }),
      ],
      [
        "task で progress_id がない",
        (s) => ({ userId: s.userId, points: 10, reason: "task", progressId: null }),
      ],
      [
        "task で reverses_entry_id がある",
        (s) => ({
          userId: s.userId,
          points: 10,
          reason: "task",
          progressId: s.progressId,
          reversesEntryId: "x",
        }),
      ],
      [
        "reversal でプラス",
        (s) => ({
          userId: s.userId,
          points: 10,
          reason: "reversal",
          progressId: s.progressId,
          reversesEntryId: "x",
        }),
      ],
      [
        "reversal で reverses_entry_id がない",
        (s) => ({ userId: s.userId, points: -10, reason: "reversal", progressId: s.progressId }),
      ],
      [
        "reversal で progress_id がない",
        (s) => ({
          userId: s.userId,
          points: -10,
          reason: "reversal",
          progressId: null,
          reversesEntryId: "x",
        }),
      ],
      [
        "adjustment で 0 点",
        (s) => ({ userId: s.userId, points: 0, reason: "adjustment", progressId: null }),
      ],
    ];

    for (const [name, build] of cases) {
      test(name, async () => {
        const setup = await setupGrantable();
        // reverses_entry_id は外部キーより先に CHECK で断られることを確かめたいので、存在しない値のままでよい
        await expect(insertEntry(build(setup))).rejects.toThrow(/point_entries_reason_fields/);
      });
    }
  });

  test("不正な reason は断る", async () => {
    const { userId, progressId } = await setupGrantable();
    await expect(insertEntry({ userId, points: 10, reason: "bonus", progressId })).rejects.toThrow(
      /point_entries_reason_values/,
    );
  });

  test("task でタスク名が空文字のものは断る", async () => {
    const { userId, progressId } = await setupGrantable();
    await expect(
      insertEntry({ userId, points: 10, reason: "task", progressId, taskTitle: "" }),
    ).rejects.toThrow(/point_entries_task_title/);
  });

  test("存在しない付与の行を取り消すものは断る", async () => {
    const { userId, progressId } = await setupGrantable();
    await expect(
      insertEntry({
        userId,
        points: -10,
        reason: "reversal",
        progressId,
        reversesEntryId: newId(),
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });

  test("adjustment は進捗なし・タスク名が空文字でも入る", async () => {
    const userId = await insertUser();
    const adminId = await insertUser({ isAdmin: true });
    const id = await insertEntry({
      userId,
      points: -3,
      reason: "adjustment",
      progressId: null,
      taskTitle: "",
      createdBy: adminId,
    });
    const row = await first<{ points: number; progress_id: string | null; task_title: string }>(
      "SELECT points, progress_id, task_title FROM point_entries WHERE id = ?",
      id,
    );
    expect(row).toEqual({ points: -3, progress_id: null, task_title: "" });
  });

  test("小数の点数は断る", async () => {
    const { userId, progressId } = await setupGrantable();
    await expect(insertEntry({ userId, points: 1.5, reason: "task", progressId })).rejects.toThrow(
      /point_entries_points_integer/,
    );
  });

  test("存在しないユーザーは断る", async () => {
    const { progressId } = await setupGrantable();
    await expect(
      insertEntry({ userId: newId(), points: 10, reason: "task", progressId }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });

  test("存在しない進捗は断る", async () => {
    const { userId } = await setupGrantable();
    await expect(
      insertEntry({ userId, points: 10, reason: "task", progressId: newId() }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
  });
});

describe("削除の制限", () => {
  test("台帳に記録がある進捗は消せない", async () => {
    const { userId, progressId } = await setupGrantable();
    await insertEntry({ userId, points: 10, reason: "task", progressId });
    await expect(run("DELETE FROM progress WHERE id = ?", progressId)).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(await first("SELECT id FROM progress WHERE id = ?", progressId)).not.toBeNull();
  });

  test("取り消しの行から参照されている付与の行は消せない", async () => {
    const { userId, progressId } = await setupGrantable();
    const grantId = await insertEntry({ userId, points: 10, reason: "task", progressId });
    await insertEntry({
      userId,
      points: -10,
      reason: "reversal",
      progressId,
      reversesEntryId: grantId,
    });
    await expect(run("DELETE FROM point_entries WHERE id = ?", grantId)).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    expect(await first("SELECT id FROM point_entries WHERE id = ?", grantId)).not.toBeNull();
  });

  test("操作した運営を消すと、台帳の created_by は NULL になる", async () => {
    const { userId, adminId, progressId } = await setupGrantable();
    const grantId = await insertEntry({
      userId,
      points: 10,
      reason: "task",
      progressId,
      createdBy: adminId,
    });
    await run("DELETE FROM users WHERE id = ?", adminId);
    const row = await first<{ created_by: string | null; points: number }>(
      "SELECT created_by, points FROM point_entries WHERE id = ?",
      grantId,
    );
    expect(row).toEqual({ created_by: null, points: 10 });
  });
});

describe("tasks", () => {
  test("type を省くと contribution になる", async () => {
    const taskId = await insertTask({ capacity: 3, closesAt: now() });
    const row = await first<{ type: string }>("SELECT type FROM tasks WHERE id = ?", taskId);
    expect(row?.type).toBe("contribution");
  });

  test("growth に定員は入れられない", async () => {
    await expect(insertTask({ type: "growth", capacity: 3 })).rejects.toThrow(
      /tasks_growth_unlimited/,
    );
  });

  test("growth に締め切りは入れられない", async () => {
    await expect(insertTask({ type: "growth", closesAt: now() })).rejects.toThrow(
      /tasks_growth_unlimited/,
    );
  });

  test("growth で定員・締め切りなしは入る", async () => {
    await expect(insertTask({ type: "growth" })).resolves.toEqual(expect.any(String));
  });

  test("定員のある contribution のタスクを growth に変えるのは断る", async () => {
    const taskId = await insertTask({ type: "contribution", capacity: 3 });
    await expect(run("UPDATE tasks SET type = 'growth' WHERE id = ?", taskId)).rejects.toThrow(
      /tasks_growth_unlimited/,
    );
    const row = await first<{ type: string }>("SELECT type FROM tasks WHERE id = ?", taskId);
    expect(row?.type).toBe("contribution");
  });

  test("不正な type は断る", async () => {
    await expect(insertTask({ type: "event" })).rejects.toThrow(/tasks_type_values/);
  });
});

// ---- 名札デバイスと出会い（0007） ----

/** デバイスを 1 台作る。beacon_id と鍵のハッシュは毎回別の値にする */
async function insertDevice({
  userId = null,
  label = "StickC 1 号機",
  beaconId = randomBeacon(),
  status = "active",
}: { userId?: string | null; label?: string; beaconId?: string; status?: string } = {}) {
  const id = newId();
  await run(
    "INSERT INTO devices (id, label, beacon_id, api_key_hash, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    label,
    beaconId,
    newId(),
    userId,
    status,
    now(),
    now(),
  );
  return id;
}

function randomBeacon() {
  return [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

type EncounterValues = {
  low: string;
  high: string;
  metOn?: string;
  grantedAt?: string | null;
  grantedBy?: string | null;
  cancelledAt?: string | null;
  cancelledBy?: string | null;
};

async function insertEncounter(e: EncounterValues) {
  const id = newId();
  await run(
    `INSERT INTO encounters (id, user_low_id, user_high_id, met_on, met_at, received_at, observer_device_id, peer_device_id, granted_at, granted_by, cancelled_at, cancelled_by)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    e.low,
    e.high,
    e.metOn ?? "2026-12-19",
    now(),
    now(),
    await insertDevice(),
    await insertDevice(),
    e.grantedAt ?? null,
    e.grantedBy ?? null,
    e.cancelledAt ?? null,
    e.cancelledBy ?? null,
  );
  return id;
}

/** ID の順に並べた 2 人 */
async function orderedPair() {
  const [low, high] = [await insertUser(), await insertUser()].sort();
  return { low: low as string, high: high as string };
}

describe("devices", () => {
  test("名前は 1〜30 文字", async () => {
    await expect(insertDevice({ label: "あ".repeat(30) })).resolves.toEqual(expect.any(String));
    await expect(insertDevice({ label: "" })).rejects.toThrow(/devices_label_length/);
    await expect(insertDevice({ label: "あ".repeat(31) })).rejects.toThrow(/devices_label_length/);
  });

  test.each([
    ["大文字", "A1B2C3D4E5F6"],
    ["11 文字", "a1b2c3d4e5f"],
    ["13 文字", "a1b2c3d4e5f60"],
    ["16 進でない文字", "a1b2c3d4e5fg"],
  ])("beacon_id が %s なら断る", async (_, beaconId) => {
    await expect(insertDevice({ beaconId })).rejects.toThrow(/devices_beacon_id_format/);
  });

  test("beacon_id の重複と、知らない状態は断る", async () => {
    const beaconId = randomBeacon();
    await insertDevice({ beaconId });
    await expect(insertDevice({ beaconId })).rejects.toThrow(
      /UNIQUE constraint failed: devices\.beacon_id/,
    );
    await expect(insertDevice({ status: "lost" })).rejects.toThrow(/devices_status_values/);
  });

  test("1 人 2 台は断る。持ち主のいないデバイスは何台でもよい", async () => {
    const userId = await insertUser();
    await insertDevice({ userId });
    await expect(insertDevice({ userId })).rejects.toThrow(
      /UNIQUE constraint failed: devices\.user_id/,
    );
    await insertDevice();
    await expect(insertDevice()).resolves.toEqual(expect.any(String));
  });

  test("存在しない持ち主は断る", async () => {
    await expect(insertDevice({ userId: newId() })).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });
});

describe("encounters", () => {
  test("順番が逆の 2 人と、自分自身との出会いは断る", async () => {
    const { low, high } = await orderedPair();
    await expect(insertEncounter({ low: high, high: low })).rejects.toThrow(
      /encounters_user_order/,
    );
    await expect(insertEncounter({ low, high: low })).rejects.toThrow(/encounters_user_order/);
  });

  test("同じ日の同じ 2 人の 2 行目は断る。別の日は入る", async () => {
    const pair = await orderedPair();
    await insertEncounter(pair);
    await expect(insertEncounter(pair)).rejects.toThrow(
      /UNIQUE constraint failed: encounters\.user_low_id, encounters\.user_high_id, encounters\.met_on/,
    );
    await expect(insertEncounter({ ...pair, metOn: "2026-12-20" })).resolves.toEqual(
      expect.any(String),
    );
  });

  test("取り消したあとの同じ日の行は入る", async () => {
    const pair = await orderedPair();
    const admin = await insertUser({ isAdmin: true });
    const first = await insertEncounter(pair);
    await run(
      "UPDATE encounters SET cancelled_at = ?, cancelled_by = ? WHERE id = ?",
      now(),
      admin,
      first,
    );
    await expect(insertEncounter(pair)).resolves.toEqual(expect.any(String));
  });

  test("_by だけがある行は断る。運営が消えて _by が空になるのはよい", async () => {
    const pair = await orderedPair();
    const admin = await insertUser({ isAdmin: true });
    await expect(insertEncounter({ ...pair, grantedBy: admin })).rejects.toThrow(
      /encounters_granted_pair/,
    );
    await expect(insertEncounter({ ...pair, cancelledBy: admin })).rejects.toThrow(
      /encounters_cancelled_pair/,
    );
    const id = await insertEncounter({ ...pair, grantedAt: now(), grantedBy: admin });
    await run("DELETE FROM users WHERE id = ?", admin);
    const row = await first<{ granted_at: string | null; granted_by: string | null }>(
      "SELECT granted_at, granted_by FROM encounters WHERE id = ?",
      id,
    );
    expect(row?.granted_at).not.toBeNull();
    expect(row?.granted_by).toBeNull();
  });

  test("出会いのある人とデバイスは消せない", async () => {
    const pair = await orderedPair();
    const id = await insertEncounter(pair);
    await expect(run("DELETE FROM users WHERE id = ?", pair.low)).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
    const row = await first<{ observer_device_id: string }>(
      "SELECT observer_device_id FROM encounters WHERE id = ?",
      id,
    );
    await expect(run("DELETE FROM devices WHERE id = ?", row?.observer_device_id)).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });
});

describe("point_entries（出会い）", () => {
  /** 出会いの付与の行を 1 件作れる状態 */
  async function setupEncounter() {
    const pair = await orderedPair();
    const encounterId = await insertEncounter(pair);
    const { progressId } = await setupGrantable();
    return { userId: pair.low, encounterId, progressId };
  }

  test("出会いの付与と、その取り消しは入る", async () => {
    const { userId, encounterId } = await setupEncounter();
    const grantId = await insertEntry({
      userId,
      points: 10,
      reason: "encounter",
      progressId: null,
      encounterId,
      taskTitle: "もも さんと会った",
    });
    await insertEntry({
      userId,
      points: -10,
      reason: "reversal",
      progressId: null,
      encounterId,
      reversesEntryId: grantId,
      taskTitle: "もも さんと会った",
    });
    const total = await first<{ sum: number }>(
      "SELECT sum(points) AS sum FROM point_entries WHERE encounter_id = ?",
      encounterId,
    );
    expect(total?.sum).toBe(0);
  });

  describe("理由と列の組み合わせの違反は断る", () => {
    const cases: [string, (s: Awaited<ReturnType<typeof setupEncounter>>) => EntryValues][] = [
      [
        "encounter で encounter_id がない",
        (s) => ({ userId: s.userId, points: 10, reason: "encounter", progressId: null }),
      ],
      [
        "encounter で progress_id がある",
        (s) => ({
          userId: s.userId,
          points: 10,
          reason: "encounter",
          progressId: s.progressId,
          encounterId: s.encounterId,
        }),
      ],
      [
        "encounter で 0 点",
        (s) => ({
          userId: s.userId,
          points: 0,
          reason: "encounter",
          progressId: null,
          encounterId: s.encounterId,
        }),
      ],
      [
        "encounter で reverses_entry_id がある",
        (s) => ({
          userId: s.userId,
          points: 10,
          reason: "encounter",
          progressId: null,
          encounterId: s.encounterId,
          reversesEntryId: "x",
        }),
      ],
      [
        "task で encounter_id がある",
        (s) => ({
          userId: s.userId,
          points: 10,
          reason: "task",
          progressId: s.progressId,
          encounterId: s.encounterId,
        }),
      ],
      [
        "reversal で progress_id と encounter_id の両方がある",
        (s) => ({
          userId: s.userId,
          points: -10,
          reason: "reversal",
          progressId: s.progressId,
          encounterId: s.encounterId,
          reversesEntryId: "x",
        }),
      ],
      [
        "reversal で progress_id も encounter_id もない",
        (s) => ({
          userId: s.userId,
          points: -10,
          reason: "reversal",
          progressId: null,
          reversesEntryId: "x",
        }),
      ],
      [
        "adjustment で encounter_id がある",
        (s) => ({
          userId: s.userId,
          points: 5,
          reason: "adjustment",
          progressId: null,
          encounterId: s.encounterId,
        }),
      ],
    ];

    for (const [name, build] of cases) {
      test(name, async () => {
        const setup = await setupEncounter();
        await expect(insertEntry(build(setup))).rejects.toThrow(/point_entries_reason_fields/);
      });
    }
  });

  test("存在しない出会いは断り、付与のある出会いは消せない", async () => {
    const { userId, encounterId } = await setupEncounter();
    await expect(
      insertEntry({
        userId,
        points: 10,
        reason: "encounter",
        progressId: null,
        encounterId: newId(),
      }),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/);
    await insertEntry({ userId, points: 10, reason: "encounter", progressId: null, encounterId });
    await expect(run("DELETE FROM encounters WHERE id = ?", encounterId)).rejects.toThrow(
      /FOREIGN KEY constraint failed/,
    );
  });
});
