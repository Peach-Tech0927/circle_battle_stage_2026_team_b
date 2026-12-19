import type {
  MyHistoryResponse,
  MySummaryResponse,
  RankingResponse,
  UserHistoryResponse,
  UserProfileResponse,
} from "@app/shared";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import { pointEntries } from "../src/db/schema";
import {
  insertGrant,
  insertProgress,
  insertReversal,
  login,
  loginAsAdmin,
  loginAsMember,
  send,
} from "./helpers";
import { freezeTime, grantTo, insertTask } from "./points-helpers";

// マイページ用（/api/me/summary、/api/me/history）と、ほかのユーザーのページ用（/api/users/:userId）。
// 順位は同じファイルのほかのテストの人にも左右されるので、決まった数ではなく
// 「ランキングの API と同じ値か」「同点なら同じか」で確かめる

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

afterEach(() => {
  vi.useRealTimers();
});

async function getJson<T>(path: string, cookie: string) {
  const res = await send("GET", path, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

/**
 * 2026-12-16（水）12:00 JST に固定し、台帳と進捗を用意する。今週は 2026-12-14（月）0:00 JST から。
 * 累計 10 + 20 − 20 + 25 = 35、今週 −20 + 25 = 5
 */
async function setUpMember() {
  freezeTime("2026-12-16T03:00:00.000Z");
  const member = await login({ name: "桃 太郎", avatarUrl: "https://example.com/a.png" });
  const old = await grantTo(member.user.id, 10, "2026-12-01T00:00:00.000Z", "タスクA");
  // 先週承認 → 今週取り消し → 今週再承認
  const taskB = await insertTask("タスクB");
  const progressB = await insertProgress(taskB.id, member.user.id, "completed");
  const revoked = await insertGrant(progressB, 20, {
    createdAt: "2026-12-08T00:00:00.000Z",
    taskTitle: "タスクB",
  });
  const reversal = await insertReversal(revoked, { createdAt: "2026-12-14T00:00:00.000Z" });
  const regrant = await insertGrant(progressB, 25, {
    createdAt: "2026-12-15T00:00:00.000Z",
    taskTitle: "タスクB",
  });

  // 取り組み中のタスク。参加中と承認待ちだけが出て、外れた・完了は出ない
  const inProgressTask = await insertTask("参加中のタスク");
  const submittedTask = await insertTask("承認待ちのタスク");
  const inProgress = await insertProgress(inProgressTask.id, member.user.id, "in_progress");
  const submitted = await insertProgress(submittedTask.id, member.user.id, "submitted");
  await insertProgress((await insertTask("外れたタスク")).id, member.user.id, "released");

  return {
    member,
    taskB,
    old,
    revoked,
    reversal,
    regrant,
    inProgress,
    inProgressTask,
    submitted,
    submittedTask,
  };
}

describe("未ログイン・存在しないユーザー", () => {
  test("未ログインはどれも 401", async () => {
    for (const path of [
      "/api/me/summary",
      "/api/me/history",
      `/api/users/${MISSING_ID}`,
      `/api/users/${MISSING_ID}/history`,
    ]) {
      expect((await send("GET", path)).status).toBe(401);
    }
  });

  test("存在しないユーザーは 404", async () => {
    const { cookie } = await loginAsMember();
    for (const path of [`/api/users/${MISSING_ID}`, `/api/users/${MISSING_ID}/history`]) {
      const res = await send("GET", path, cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
  });

  test("不正なカーソルは 400", async () => {
    const { cookie, user } = await loginAsMember();
    for (const path of ["/api/me/history", `/api/users/${user.id}/history`]) {
      const res = await send("GET", `${path}?cursor=bad`, cookie);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "invalid_cursor" });
    }
  });
});

describe("GET /api/me/summary", () => {
  test("本人の情報・合計・取り組み中のタスク・取り消しも含む獲得履歴を返す", async () => {
    const s = await setUpMember();
    const summary = await getJson<MySummaryResponse>("/api/me/summary", s.member.cookie);

    expect(Object.keys(summary).sort()).toEqual(
      [
        "activeTasks",
        "adminReleasedTasks",
        "history",
        "totalPoints",
        "totalRank",
        "user",
        "weekPoints",
        "weekRank",
      ].sort(),
    );
    expect(summary.user).toEqual({
      id: s.member.user.id,
      githubUsername: s.member.user.githubUsername,
      name: "桃 太郎",
      avatarUrl: "https://example.com/a.png",
      isAdmin: false,
    });
    expect(summary.totalPoints).toBe(35);
    expect(summary.weekPoints).toBe(5);

    // 同じ時刻に参加したので、ID の大きい順に並ぶ
    const active = [
      { progress: s.inProgress, task: s.inProgressTask },
      { progress: s.submitted, task: s.submittedTask },
    ].sort((a, b) => (a.progress.id < b.progress.id ? 1 : -1));
    expect(summary.activeTasks).toEqual(
      active.map(({ progress, task }) => ({
        progressId: progress.id,
        status: progress.status,
        joinedAt: progress.createdAt,
        task: {
          id: task.id,
          title: task.title,
          type: task.type,
          rewardPoints: task.rewardPoints,
          status: task.status,
        },
      })),
    );

    // 本人には、取り消しの行と取り消された付与も、見分けが付く形で見せる
    expect(summary.history).toEqual({
      items: [
        {
          id: s.regrant.id,
          reason: "task",
          taskId: s.taskB.id,
          taskTitle: "タスクB",
          points: 25,
          createdAt: "2026-12-15T00:00:00.000Z",
          reversed: false,
          reversesEntryId: null,
          reversedReason: null,
        },
        {
          id: s.reversal.id,
          reason: "reversal",
          taskId: s.taskB.id,
          taskTitle: "タスクB",
          points: -20,
          createdAt: "2026-12-14T00:00:00.000Z",
          reversed: false,
          reversesEntryId: s.revoked.id,
          reversedReason: "task",
        },
        {
          id: s.revoked.id,
          reason: "task",
          taskId: s.taskB.id,
          taskTitle: "タスクB",
          points: 20,
          createdAt: "2026-12-08T00:00:00.000Z",
          reversed: true,
          reversesEntryId: null,
          reversedReason: null,
        },
        {
          id: s.old.id,
          reason: "task",
          taskId: expect.any(String),
          taskTitle: "タスクA",
          points: 10,
          createdAt: "2026-12-01T00:00:00.000Z",
          reversed: false,
          reversesEntryId: null,
          reversedReason: null,
        },
      ],
      nextCursor: null,
    });
  });

  test("順位はランキングの API と同じ値。台帳に行がなければ 0 点で順位なし", async () => {
    const s = await setUpMember();
    const summary = await getJson<MySummaryResponse>("/api/me/summary", s.member.cookie);
    const week = await getJson<RankingResponse>("/api/ranking?period=week", s.member.cookie);
    const total = await getJson<RankingResponse>("/api/ranking?period=total", s.member.cookie);
    expect(summary.weekRank).not.toBeNull();
    expect(summary.weekRank).toBe(week.me.rank);
    expect(summary.totalRank).not.toBeNull();
    expect(summary.totalRank).toBe(total.me.rank);

    const empty = await loginAsMember();
    const emptySummary = await getJson<MySummaryResponse>("/api/me/summary", empty.cookie);
    expect(emptySummary).toMatchObject({
      totalPoints: 0,
      weekPoints: 0,
      totalRank: null,
      weekRank: null,
      activeTasks: [],
      history: { items: [], nextCursor: null },
    });
  });

  test("運営は本人の情報に isAdmin: true が入る", async () => {
    const admin = await loginAsAdmin();
    const summary = await getJson<MySummaryResponse>("/api/me/summary", admin.cookie);
    expect(summary.user.isAdmin).toBe(true);
  });
});

describe("GET /api/users/:userId", () => {
  test("ほかの人には決めた項目だけを返し、取り消し・取り組み中のタスク・運営かどうかは返さない", async () => {
    const s = await setUpMember();
    const viewer = await loginAsMember();
    const profile = await getJson<UserProfileResponse>(
      `/api/users/${s.member.user.id}`,
      viewer.cookie,
    );

    expect(Object.keys(profile).sort()).toEqual(
      ["history", "totalPoints", "totalRank", "user", "weekPoints", "weekRank"].sort(),
    );
    expect(profile.user).toEqual({
      id: s.member.user.id,
      githubUsername: s.member.user.githubUsername,
      name: "桃 太郎",
      avatarUrl: "https://example.com/a.png",
    });
    expect(profile.totalPoints).toBe(35);
    expect(profile.weekPoints).toBe(5);
    // 有効な獲得だけ。取り消しの行と取り消された付与は出ない
    expect(profile.history).toEqual({
      items: [
        {
          id: s.regrant.id,
          reason: "task",
          taskId: s.taskB.id,
          taskTitle: "タスクB",
          points: 25,
          createdAt: "2026-12-15T00:00:00.000Z",
        },
        {
          id: s.old.id,
          reason: "task",
          taskId: expect.any(String),
          taskTitle: "タスクA",
          points: 10,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      nextCursor: null,
    });
    for (const item of profile.history.items) {
      expect(Object.keys(item).sort()).toEqual([
        "createdAt",
        "id",
        "points",
        "reason",
        "taskId",
        "taskTitle",
      ]);
    }

    // 順位はマイページと同じ
    const summary = await getJson<MySummaryResponse>("/api/me/summary", s.member.cookie);
    expect(profile.totalRank).toBe(summary.totalRank);
    expect(profile.weekRank).toBe(summary.weekRank);
  });

  test("運営のページでも isAdmin は返さない。本人の ID を指定しても、ほかの人から見える形で返す", async () => {
    const admin = await loginAsAdmin();
    const viewer = await loginAsMember();
    const profile = await getJson<UserProfileResponse>(
      `/api/users/${admin.user.id}`,
      viewer.cookie,
    );
    expect(Object.keys(profile.user).sort()).toEqual(
      ["avatarUrl", "githubUsername", "id", "name"].sort(),
    );

    const self = await getJson<UserProfileResponse>(`/api/users/${viewer.user.id}`, viewer.cookie);
    expect(Object.keys(self).sort()).toEqual(
      ["history", "totalPoints", "totalRank", "user", "weekPoints", "weekRank"].sort(),
    );
  });

  test("合計がマイナスの人の順位は null", async () => {
    freezeTime("2026-12-16T03:00:00.000Z");
    const minus = await loginAsMember();
    const viewer = await loginAsMember();
    // 運営の修正（adjustment）で累計も今週もマイナスにする。作る API はまだないので DB に直接入れる
    await drizzle(env.DB)
      .insert(pointEntries)
      .values({
        id: crypto.randomUUID(),
        userId: minus.user.id,
        points: -5,
        reason: "adjustment",
        taskTitle: "",
        dedupeKey: `adjust:${crypto.randomUUID()}`,
        createdAt: "2026-12-15T00:00:00.000Z",
      });
    const profile = await getJson<UserProfileResponse>(
      `/api/users/${minus.user.id}`,
      viewer.cookie,
    );
    expect(profile).toMatchObject({
      totalPoints: -5,
      weekPoints: -5,
      totalRank: null,
      weekRank: null,
    });
    // adjustment はタスクの獲得ではないので、ほかの人の履歴には出ない
    expect(profile.history).toEqual({ items: [], nextCursor: null });
  });

  test("同じ累計の 2 人は同じ順位", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    await grantTo(a.user.id, 7, "2026-05-01T00:00:00.000Z");
    await grantTo(b.user.id, 3, "2026-05-01T00:00:00.000Z");
    await grantTo(b.user.id, 4, "2026-05-02T00:00:00.000Z");
    const pa = await getJson<UserProfileResponse>(`/api/users/${a.user.id}`, b.cookie);
    const pb = await getJson<UserProfileResponse>(`/api/users/${b.user.id}`, a.cookie);
    expect(pa.totalPoints).toBe(7);
    expect(pa.totalRank).not.toBeNull();
    expect(pa.totalRank).toBe(pb.totalRank);
  });
});

describe("獲得履歴のページ分け", () => {
  test("ちょうど 30 件なら続きはない", async () => {
    const member = await loginAsMember();
    for (let i = 0; i < 30; i++) {
      await grantTo(member.user.id, 1, "2026-04-01T00:00:00.000Z");
    }
    const profile = await getJson<UserProfileResponse>(
      `/api/users/${member.user.id}`,
      member.cookie,
    );
    expect(profile.history.items).toHaveLength(30);
    expect(profile.history.nextCursor).toBeNull();
  });

  test("ほかの人の履歴: 有効な獲得だけを 30 件ずつ、続きはカーソルで取る", async () => {
    const member = await loginAsMember();
    const viewer = await loginAsMember();
    const valid: { id: string; createdAt: string }[] = [];
    for (let i = 0; i < 33; i++) {
      // 3 件ずつ同じ日時にして、同じ created_at をまたぐ区切りも確かめる
      const createdAt = new Date(
        Date.parse("2026-04-01T00:00:00.000Z") + Math.floor(i / 3) * 1000,
      ).toISOString();
      valid.push(await grantTo(member.user.id, 1, createdAt));
    }
    // 取り消された付与は数えない
    for (let i = 0; i < 3; i++) {
      const grant = await grantTo(member.user.id, 1, "2026-04-02T00:00:00.000Z");
      await insertReversal(grant, { createdAt: "2026-04-03T00:00:00.000Z" });
    }
    valid.sort((a, b) =>
      a.createdAt === b.createdAt ? (a.id < b.id ? 1 : -1) : a.createdAt < b.createdAt ? 1 : -1,
    );

    const profile = await getJson<UserProfileResponse>(
      `/api/users/${member.user.id}`,
      viewer.cookie,
    );
    expect(profile.history.items.map((item) => item.id)).toEqual(
      valid.slice(0, 30).map((v) => v.id),
    );
    expect(profile.history.nextCursor).not.toBeNull();

    const rest = await getJson<UserHistoryResponse>(
      `/api/users/${member.user.id}/history?cursor=${encodeURIComponent(profile.history.nextCursor ?? "")}`,
      viewer.cookie,
    );
    expect(rest.items.map((item) => item.id)).toEqual(valid.slice(30).map((v) => v.id));
    expect(rest.nextCursor).toBeNull();
  });

  test("本人の履歴: 取り消しの行も含めて 30 件ずつ、続きは /api/me/history で取る", async () => {
    const member = await loginAsMember();
    // 付与 24 行と取り消し 12 行で 36 行。1 ページ目は 30 行、続きは 6 行
    const all: { id: string; createdAt: string }[] = [];
    for (let i = 0; i < 24; i++) {
      const at = (offset: number) =>
        new Date(Date.parse("2026-04-01T00:00:00.000Z") + (i * 2 + offset) * 1000).toISOString();
      const grant = await grantTo(member.user.id, 2, at(0));
      all.push(grant);
      // 半分は取り消す。本人の履歴には付与と取り消しの両方が並ぶ
      if (i % 2 === 0) all.push(await insertReversal(grant, { createdAt: at(1) }));
    }
    all.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

    const summary = await getJson<MySummaryResponse>("/api/me/summary", member.cookie);
    expect(summary.history.items.map((item) => item.id)).toEqual(all.slice(0, 30).map((e) => e.id));
    expect(summary.history.nextCursor).not.toBeNull();

    const rest = await getJson<MyHistoryResponse>(
      `/api/me/history?cursor=${encodeURIComponent(summary.history.nextCursor ?? "")}`,
      member.cookie,
    );
    expect(rest.items.map((item) => item.id)).toEqual(all.slice(30).map((e) => e.id));
    expect(rest.nextCursor).toBeNull();
    // 取り消しの行は、取り消した付与がどのページにあっても、その理由（タスク）を持つ。ほかの行は null
    for (const item of [...summary.history.items, ...rest.items]) {
      expect(item.reversedReason).toBe(item.reason === "reversal" ? "task" : null);
    }

    // 最初のページも /api/me/history で取れる
    const first = await getJson<MyHistoryResponse>("/api/me/history", member.cookie);
    expect(first).toEqual(summary.history);
  });

  test("本人の履歴: 同じ created_at の行がページの境目をまたいでも、重複も抜けもない", async () => {
    const member = await loginAsMember();
    const rows: { id: string; createdAt: string }[] = [];
    // 35 行すべて同じ日時。並びと区切りは id だけで決まる
    for (let i = 0; i < 35; i++) {
      rows.push(await grantTo(member.user.id, 1, "2026-04-05T00:00:00.000Z"));
    }
    rows.sort((a, b) => (a.id < b.id ? 1 : -1));

    const first = await getJson<MyHistoryResponse>("/api/me/history", member.cookie);
    expect(first.items.map((item) => item.id)).toEqual(rows.slice(0, 30).map((r) => r.id));
    expect(first.nextCursor).not.toBeNull();
    const rest = await getJson<MyHistoryResponse>(
      `/api/me/history?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
      member.cookie,
    );
    expect(rest.items.map((item) => item.id)).toEqual(rows.slice(30).map((r) => r.id));
    expect(rest.nextCursor).toBeNull();
  });
});
