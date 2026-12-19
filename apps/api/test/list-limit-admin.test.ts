import {
  type AdminParticipantsResponse,
  type AdminSubmissionsResponse,
  LIST_LIMIT,
} from "@app/shared";
import { describe, expect, test } from "vitest";
import { pointEntries, progress, tasks, users } from "../src/db/schema";
import { insertMany, loginAsAdmin, send } from "./helpers";

// 運営が見る一覧（承認待ち・参加者）の件数の上限（#48）。
// 承認待ちは DB のすべての承認待ちを数えるので、ほかのテストの行が混ざらないようファイルを分けている。
// 参加者のテストでは承認待ち（submitted）の行を作らない

const pad = (i: number) => String(i).padStart(4, "0");
const minutesAfter = (minutes: number) =>
  new Date(Date.parse("2026-01-01T00:00:00.000Z") + minutes * 60_000).toISOString();

/** GitHub の数値 ID は UNIQUE。helpers.ts の login() と重ならないよう、大きな値から振る */
let nextGithubId = 1_000_000;

/** ユーザーを count 人まとめて作り、ID を返す。ID は prefix と番号で、並びが番号の順になる */
async function insertUsers(prefix: string, count: number) {
  const now = new Date().toISOString();
  const rows = Array.from({ length: count }, (_, i) => {
    const githubId = nextGithubId++;
    return {
      id: `${prefix}-${pad(i)}`,
      githubId,
      githubUsername: `bulk-${githubId}`,
      createdAt: now,
      updatedAt: now,
    };
  });
  await insertMany(users, rows);
  return rows.map((row) => row.id);
}

async function insertTask(id: string, capacity: number | null = null) {
  const now = new Date().toISOString();
  await insertMany(tasks, [
    {
      id,
      title: "タスク",
      description: "説明",
      rewardPoints: 10,
      createdAt: now,
      updatedAt: now,
      capacity,
      type: "contribution",
    },
  ]);
}

type ProgressInput = {
  id: string;
  userId: string;
  status: "in_progress" | "submitted" | "completed" | "released";
  at: string;
};

const insertProgressRows = (taskId: string, rows: ProgressInput[]) =>
  insertMany(
    progress,
    rows.map(({ id, userId, status, at }) => ({
      id,
      taskId,
      userId,
      status,
      releasedReason: status === "released" ? ("admin" as const) : null,
      createdAt: at,
      updatedAt: at,
    })),
  );

describe("GET /api/admin/submissions（承認待ちの一覧）の上限", () => {
  test("上限ちょうどなら truncated は false、1 件超えたら依頼が古い順に上限まで返して truncated は true", async () => {
    const admin = await loginAsAdmin();
    const get = async () => {
      const res = await send("GET", "/api/admin/submissions", admin.cookie);
      expect(res.status).toBe(200);
      return (await res.json()) as AdminSubmissionsResponse;
    };
    await insertTask("task-submissions");
    const userIds = await insertUsers("sub-user", LIST_LIMIT + 1);

    // 0 〜 199 番目。番号が大きいほど新しい依頼。0 と 1 は同じ日時にし、同時刻は ID 順で並ぶことも確かめる
    await insertProgressRows(
      "task-submissions",
      Array.from({ length: LIST_LIMIT }, (_, i) => ({
        id: `sub-${pad(i)}`,
        userId: userIds[i]!,
        status: "submitted" as const,
        at: minutesAfter(Math.max(i, 1)),
      })),
    );
    const exact = await get();
    expect(exact.truncated).toBe(false);
    expect(exact.items).toHaveLength(LIST_LIMIT);

    // いちばん新しい依頼を 1 件足す。切り捨てられるのは並びの最後（いちばん新しい依頼）
    await insertProgressRows("task-submissions", [
      {
        id: `sub-${pad(LIST_LIMIT)}`,
        userId: userIds[LIST_LIMIT]!,
        status: "submitted",
        at: minutesAfter(LIST_LIMIT + 1),
      },
    ]);
    const over = await get();
    expect(over.truncated).toBe(true);
    expect(over.items.map((item) => item.progressId)).toEqual(
      Array.from({ length: LIST_LIMIT }, (_, i) => `sub-${pad(i)}`),
    );
  });
});

describe("GET /api/admin/tasks/:taskId/participants（参加者）の上限", () => {
  test("上限ちょうどなら truncated は false、1 人超えたら参加した順に上限まで返して truncated は true", async () => {
    const admin = await loginAsAdmin();
    await insertTask("task-participants");
    const userIds = await insertUsers("part-user", LIST_LIMIT + 1);
    const get = async () => {
      const res = await send(
        "GET",
        "/api/admin/tasks/task-participants/participants",
        admin.cookie,
      );
      expect(res.status).toBe(200);
      return (await res.json()) as AdminParticipantsResponse;
    };

    // 0 と 1 は同じ日時に参加させ、同時刻は ID 順で並ぶことも確かめる
    await insertProgressRows(
      "task-participants",
      Array.from({ length: LIST_LIMIT }, (_, i) => ({
        id: `part-${pad(i)}`,
        userId: userIds[i]!,
        status: "in_progress" as const,
        at: minutesAfter(Math.max(i, 1)),
      })),
    );
    const exact = await get();
    expect(exact.truncated).toBe(false);
    expect(exact.participants).toHaveLength(LIST_LIMIT);

    // いちばん後に参加した人を 1 人足す。切り捨てられるのはその人
    await insertProgressRows("task-participants", [
      {
        id: `part-${pad(LIST_LIMIT)}`,
        userId: userIds[LIST_LIMIT]!,
        status: "in_progress",
        at: minutesAfter(LIST_LIMIT + 1),
      },
    ]);
    const over = await get();
    expect(over.truncated).toBe(true);
    expect(over.participants.map((p) => p.progressId)).toEqual(
      Array.from({ length: LIST_LIMIT }, (_, i) => `part-${pad(i)}`),
    );
  });

  test("承認の取り消しと再承認があった人が混ざっても、1 人 1 行のまま上限で切る", async () => {
    const admin = await loginAsAdmin();
    await insertTask("task-regrant");
    const userIds = await insertUsers("regrant-user", LIST_LIMIT + 1);
    const get = async () => {
      const res = await send("GET", "/api/admin/tasks/task-regrant/participants", admin.cookie);
      expect(res.status).toBe(200);
      return (await res.json()) as AdminParticipantsResponse;
    };

    // 0 番目の人は完了。付与 → 取り消し → 再付与で、台帳に 3 行ある
    await insertProgressRows("task-regrant", [
      { id: "regrant-0000", userId: userIds[0]!, status: "completed", at: minutesAfter(0) },
      ...Array.from({ length: LIST_LIMIT - 1 }, (_, k) => ({
        id: `regrant-${pad(k + 1)}`,
        userId: userIds[k + 1]!,
        status: "in_progress" as const,
        at: minutesAfter(k + 1),
      })),
    ]);
    const base = { userId: userIds[0]!, progressId: "regrant-0000", taskTitle: "タスク" };
    await insertMany(pointEntries, [
      {
        ...base,
        id: "grant-1",
        points: 10,
        reason: "task",
        dedupeKey: "grant:1",
        createdAt: minutesAfter(1),
      },
      {
        ...base,
        id: "reversal-1",
        points: -10,
        reason: "reversal",
        reversesEntryId: "grant-1",
        dedupeKey: "reverse:grant-1",
        createdAt: minutesAfter(2),
      },
      {
        ...base,
        id: "grant-2",
        points: 20,
        reason: "task",
        dedupeKey: "grant:2",
        createdAt: minutesAfter(3),
      },
    ]);

    const check = async (truncated: boolean) => {
      const body = await get();
      expect(body.truncated).toBe(truncated);
      expect(body.participants).toHaveLength(LIST_LIMIT);
      const ids = body.participants.map((p) => p.progressId);
      expect(new Set(ids).size).toBe(LIST_LIMIT);
      // 有効な付与（再付与の行）だけが付く
      expect(body.participants[0]?.grant).toMatchObject({ entryId: "grant-2", points: 20 });
    };
    await check(false);

    await insertProgressRows("task-regrant", [
      {
        id: `regrant-${pad(LIST_LIMIT)}`,
        userId: userIds[LIST_LIMIT]!,
        status: "in_progress",
        at: minutesAfter(LIST_LIMIT + 1),
      },
    ]);
    await check(true);
  });

  test("一覧を上限で切っても、満員かどうかは切る前の人数で決める", async () => {
    const admin = await loginAsAdmin();
    const capacity = LIST_LIMIT + 5;
    await insertTask("task-capacity", capacity);
    const userIds = await insertUsers("cap-user", capacity + 1);
    const closedReasons = async () => {
      const res = await send("GET", "/api/admin/tasks/task-capacity/participants", admin.cookie);
      expect(res.status).toBe(200);
      const body = (await res.json()) as AdminParticipantsResponse;
      expect(body.participants).toHaveLength(LIST_LIMIT);
      expect(body.truncated).toBe(true);
      return body.task.closedReasons;
    };

    // 定員より 1 人少ない参加者と、外れた人（数えない）が 1 人
    await insertProgressRows("task-capacity", [
      ...Array.from({ length: capacity - 1 }, (_, i) => ({
        id: `cap-${pad(i)}`,
        userId: userIds[i]!,
        status: "in_progress" as const,
        at: minutesAfter(i),
      })),
      {
        id: "cap-released",
        userId: userIds[capacity]!,
        status: "released",
        at: minutesAfter(0),
      },
    ]);
    expect(await closedReasons()).toEqual([]);

    // 定員に達したら満員
    await insertProgressRows("task-capacity", [
      {
        id: `cap-${pad(capacity - 1)}`,
        userId: userIds[capacity - 1]!,
        status: "in_progress",
        at: minutesAfter(capacity),
      },
    ]);
    expect(await closedReasons()).toEqual(["capacity_reached"]);
  });
});
