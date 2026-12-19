import type {
  AdminApproveResponse,
  AdminParticipantsResponse,
  AdminRecentGrantsResponse,
  AdminReverseResponse,
  AdminSubmissionsResponse,
} from "@app/shared";
import { env } from "cloudflare:workers";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { type ProgressRow, pointEntries, progress, tasks } from "../src/db/schema";
import { isUniqueError } from "../src/tasks/admin-approval-routes";
import {
  insertGrant,
  insertProgress,
  insertReversal,
  login,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
} from "./helpers";
import { insertTask } from "./points-helpers";

// 運営の承認・非承認・承認の取り消し（/api/admin/progress/…、/api/admin/point-entries/…）と、
// 運営が見る一覧（/api/admin/submissions、/api/admin/recent-grants、/api/admin/tasks/:taskId/participants）。
// 参加・判定依頼の API は別の PR で作るので、進捗の行は insertProgress で直接入れて状態を用意する

const db = drizzle(env.DB);
const MISSING_ID = "00000000-0000-4000-8000-000000000000";

/** 本文なしの POST */
function post(path: string, cookie?: string) {
  return request(path, { method: "POST", headers: cookie ? { Cookie: cookie } : {} });
}

const approve = (progressId: string, cookie?: string) =>
  post(`/api/admin/progress/${progressId}/approve`, cookie);
const reject = (progressId: string, cookie?: string) =>
  post(`/api/admin/progress/${progressId}/reject`, cookie);
const reverse = (entryId: string, cookie?: string) =>
  post(`/api/admin/point-entries/${entryId}/reverse`, cookie);

async function errorOf(res: Response) {
  return ((await res.json()) as { ok: false; error: string }).error;
}

/** 配点とタイトルを指定してタスクを作る */
async function taskWith(rewardPoints: number, title = "部室の掃除") {
  const task = await insertTask(title);
  await db.update(tasks).set({ rewardPoints }).where(eq(tasks.id, task.id));
  return { ...task, rewardPoints };
}

/** メンバー 1 人が、指定の状態でタスクに参加している状態を作る */
async function setUp(status: ProgressRow["status"] = "submitted", rewardPoints = 30) {
  const admin = await loginAsAdmin();
  const member = await loginAsMember();
  const task = await taskWith(rewardPoints);
  const row = await insertProgress(task.id, member.user.id, status);
  return { admin, member, task, progressRow: row };
}

const progressOf = async (id: string) =>
  (await db.select().from(progress).where(eq(progress.id, id)))[0];

const entriesOf = (progressId: string) =>
  db.select().from(pointEntries).where(eq(pointEntries.progressId, progressId));

/** 台帳の合計。合計は保存せず sum(points) で集計する（#28 の 4 節） */
async function totalOf(userId: string) {
  const [row] = await db
    .select({ total: sql<number>`coalesce(sum(${pointEntries.points}), 0)` })
    .from(pointEntries)
    .where(eq(pointEntries.userId, userId));
  return Number(row?.total);
}

describe("権限", () => {
  const paths = [
    ["GET", "/api/admin/submissions"],
    ["GET", "/api/admin/recent-grants"],
    ["GET", `/api/admin/tasks/${MISSING_ID}/participants`],
    ["POST", `/api/admin/progress/${MISSING_ID}/approve`],
    ["POST", `/api/admin/progress/${MISSING_ID}/reject`],
    ["POST", `/api/admin/point-entries/${MISSING_ID}/reverse`],
  ] as const;

  test.each(paths)("%s %s は未ログインなら 401", async (method, path) => {
    const res = await request(path, { method });
    expect(res.status).toBe(401);
  });

  test.each(paths)("%s %s はメンバーなら 403", async (method, path) => {
    const { cookie } = await loginAsMember();
    const res = await request(path, { method, headers: { Cookie: cookie } });
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("forbidden");
  });

  test("メンバーが承認しようとしても、台帳と進捗は変わらない", async () => {
    const { member, progressRow } = await setUp();
    const other = await loginAsMember();
    expect((await approve(progressRow.id, other.cookie)).status).toBe(403);
    expect((await approve(progressRow.id, member.cookie)).status).toBe(403);
    expect((await progressOf(progressRow.id))?.status).toBe("submitted");
    expect(await entriesOf(progressRow.id)).toEqual([]);
  });
});

describe("POST /api/admin/progress/:progressId/approve（承認）", () => {
  test("承認待ちを承認すると、台帳に 1 行入り、進捗が完了になる", async () => {
    const { admin, member, task, progressRow } = await setUp("submitted", 30);
    const res = await approve(progressRow.id, admin.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminApproveResponse;
    expect(body).toMatchObject({
      ok: true,
      progressId: progressRow.id,
      status: "completed",
      entry: { userId: member.user.id, points: 30, taskTitle: task.title },
    });

    const entries = await entriesOf(progressRow.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      id: body.entry.id,
      userId: member.user.id,
      points: 30,
      reason: "task",
      reversesEntryId: null,
      taskTitle: task.title,
      dedupeKey: `grant:${progressRow.id}:1`,
      createdBy: admin.user.id,
    });
    const after = await progressOf(progressRow.id);
    expect(after?.status).toBe("completed");
    expect(after?.updatedAt).toBe(entries[0]?.createdAt);
    expect(await totalOf(member.user.id)).toBe(30);
  });

  test("点数とタスク名は、承認した時点の tasks の値になる", async () => {
    const { admin, task, progressRow } = await setUp("submitted", 30);
    await db
      .update(tasks)
      .set({ rewardPoints: 45, title: "部室の大掃除" })
      .where(eq(tasks.id, task.id));
    const body = (await (
      await approve(progressRow.id, admin.cookie)
    ).json()) as AdminApproveResponse;
    expect(body.entry).toMatchObject({ points: 45, taskTitle: "部室の大掃除" });
  });

  test.each(["in_progress", "completed", "released"] as const)(
    "%s は承認できず 409（invalid_state）で、台帳は変わらない",
    async (status) => {
      const { admin, progressRow } = await setUp(status);
      const res = await approve(progressRow.id, admin.cookie);
      expect(res.status).toBe(409);
      expect(await errorOf(res)).toBe("invalid_state");
      expect(await entriesOf(progressRow.id)).toEqual([]);
      expect((await progressOf(progressRow.id))?.status).toBe(status);
    },
  );

  test("同じ要求を 2 回送ると、2 回目は 409 で、台帳は 1 行のまま", async () => {
    const { admin, progressRow } = await setUp();
    expect((await approve(progressRow.id, admin.cookie)).status).toBe(200);
    const second = await approve(progressRow.id, admin.cookie);
    expect(second.status).toBe(409);
    expect(await errorOf(second)).toBe("invalid_state");
    expect(await entriesOf(progressRow.id)).toHaveLength(1);
  });

  test("2 人の運営が同時に承認しても、台帳は 1 行で、進捗は完了になる", async () => {
    const { admin, member, progressRow } = await setUp("submitted", 30);
    const otherAdmin = await loginAsAdmin();
    const responses = await Promise.all([
      approve(progressRow.id, admin.cookie),
      approve(progressRow.id, otherAdmin.cookie),
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(await entriesOf(progressRow.id)).toHaveLength(1);
    expect((await progressOf(progressRow.id))?.status).toBe("completed");
    expect(await totalOf(member.user.id)).toBe(30);
  });

  test("dedupe_key がすでにあれば、一意制約で止まり 500 ではなく 409 になり、進捗も変わらない", async () => {
    const { admin, member, progressRow } = await setUp();
    // 同時に承認して同じ n を数えた状況を作るため、同じ dedupe_key の行を先に入れておく
    // （状態の条件を満たしたまま一意制約に当てたいので、有効な付与と数えられない adjustment の行にする）
    await db.insert(pointEntries).values({
      id: crypto.randomUUID(),
      userId: member.user.id,
      points: 1,
      reason: "adjustment",
      progressId: null,
      taskTitle: "",
      dedupeKey: `grant:${progressRow.id}:1`,
      createdAt: new Date().toISOString(),
    });
    const res = await approve(progressRow.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("already_granted");
    expect((await progressOf(progressRow.id))?.status).toBe("submitted");
    expect(await entriesOf(progressRow.id)).toEqual([]);
  });

  test("同じ人・同じタスクに取り消されていない付与があれば、別の進捗でも承認できない（409 already_granted）", async () => {
    const { admin, member, task, progressRow } = await setUp("completed");
    await insertGrant(progressRow, 30);
    // 外れたことにして、参加し直した新しい進捗を承認待ちにする（ふつうは起きないが、DB の条件で守れているかを見る）
    await db
      .update(progress)
      .set({ status: "released", releasedReason: "admin" })
      .where(eq(progress.id, progressRow.id));
    const again = await insertProgress(task.id, member.user.id, "submitted");
    const res = await approve(again.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("already_granted");
    expect(await entriesOf(again.id)).toEqual([]);
    expect((await progressOf(again.id))?.status).toBe("submitted");
  });

  test("運営は自分の分を承認できない（403 own_progress）", async () => {
    const admin = await loginAsAdmin();
    const task = await taskWith(30);
    const row = await insertProgress(task.id, admin.user.id, "submitted");
    const res = await approve(row.id, admin.cookie);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("own_progress");
    expect(await entriesOf(row.id)).toEqual([]);
    expect((await progressOf(row.id))?.status).toBe("submitted");

    // ほかの運営なら承認できる
    const other = await loginAsAdmin();
    expect((await approve(row.id, other.cookie)).status).toBe(200);
  });

  test("存在しない進捗は 404", async () => {
    const admin = await loginAsAdmin();
    const res = await approve(MISSING_ID, admin.cookie);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toBe("not_found");
  });
});

describe("POST /api/admin/progress/:progressId/reject（非承認）", () => {
  test.each(["in_progress", "submitted"] as const)(
    "%s から外れ（released・admin）になり、台帳には触らない",
    async (status) => {
      const { admin, progressRow } = await setUp(status);
      const res = await reject(progressRow.id, admin.cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ok: true,
        progressId: progressRow.id,
        status: "released",
      });
      const after = await progressOf(progressRow.id);
      expect(after).toMatchObject({ status: "released", releasedReason: "admin" });
      expect(await entriesOf(progressRow.id)).toEqual([]);
    },
  );

  test.each(["completed", "released"] as const)("%s は非承認できず 409", async (status) => {
    const { admin, progressRow } = await setUp(status);
    const res = await reject(progressRow.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("invalid_state");
    expect((await progressOf(progressRow.id))?.status).toBe(status);
  });

  test("完了の進捗を非承認にしようとしても、付与の行は残る", async () => {
    const { admin, member, progressRow } = await setUp("completed");
    await insertGrant(progressRow, 30);
    expect((await reject(progressRow.id, admin.cookie)).status).toBe(409);
    expect(await totalOf(member.user.id)).toBe(30);
  });

  test("運営は自分の分を非承認にできない（403 own_progress）", async () => {
    const admin = await loginAsAdmin();
    const task = await taskWith(30);
    const row = await insertProgress(task.id, admin.user.id, "submitted");
    const res = await reject(row.id, admin.cookie);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("own_progress");
    expect((await progressOf(row.id))?.status).toBe("submitted");
  });

  test("存在しない進捗は 404", async () => {
    const admin = await loginAsAdmin();
    expect((await reject(MISSING_ID, admin.cookie)).status).toBe(404);
  });
});

/** 承認まで済ませ、付与の行を返す */
async function approved(rewardPoints = 30) {
  const ctx = await setUp("submitted", rewardPoints);
  const res = await approve(ctx.progressRow.id, ctx.admin.cookie);
  expect(res.status).toBe(200);
  const { entry } = (await res.json()) as AdminApproveResponse;
  return { ...ctx, grant: entry };
}

describe("POST /api/admin/point-entries/:entryId/reverse（承認の取り消し）", () => {
  test("符号を反転した行が入り、進捗が承認待ちに戻り、合計が 0 になる", async () => {
    const { admin, member, task, progressRow, grant } = await approved(30);
    const res = await reverse(grant.id, admin.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminReverseResponse;
    expect(body).toMatchObject({
      ok: true,
      progressId: progressRow.id,
      status: "submitted",
      entry: { userId: member.user.id, points: -30, taskTitle: task.title },
    });

    const [reversal] = await db
      .select()
      .from(pointEntries)
      .where(eq(pointEntries.id, body.entry.id));
    expect(reversal).toMatchObject({
      userId: member.user.id,
      points: -30,
      reason: "reversal",
      progressId: progressRow.id,
      reversesEntryId: grant.id,
      taskTitle: task.title,
      dedupeKey: `reverse:${grant.id}`,
      createdBy: admin.user.id,
    });
    expect((await progressOf(progressRow.id))?.status).toBe("submitted");
    expect(await totalOf(member.user.id)).toBe(0);
  });

  test("二重の取り消しは 409（already_reversed）で、反転の行は 1 行のまま", async () => {
    const { admin, progressRow, grant } = await approved();
    expect((await reverse(grant.id, admin.cookie)).status).toBe(200);
    const second = await reverse(grant.id, admin.cookie);
    expect(second.status).toBe(409);
    expect(await errorOf(second)).toBe("already_reversed");
    const reversals = (await entriesOf(progressRow.id)).filter((e) => e.reason === "reversal");
    expect(reversals).toHaveLength(1);
  });

  test("同時に 2 回取り消しても、反転の行は 1 行だけ", async () => {
    const { admin, member, progressRow, grant } = await approved(30);
    const otherAdmin = await loginAsAdmin();
    const responses = await Promise.all([
      reverse(grant.id, admin.cookie),
      reverse(grant.id, otherAdmin.cookie),
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    const reversals = (await entriesOf(progressRow.id)).filter((e) => e.reason === "reversal");
    expect(reversals).toHaveLength(1);
    expect((await progressOf(progressRow.id))?.status).toBe("submitted");
    expect(await totalOf(member.user.id)).toBe(0);
  });

  test("dedupe_key がぶつかっても 500 ではなく 409 になり、進捗は完了のまま", async () => {
    const { admin, member, progressRow, grant } = await approved();
    await db.insert(pointEntries).values({
      id: crypto.randomUUID(),
      userId: member.user.id,
      points: 1,
      reason: "adjustment",
      taskTitle: "",
      dedupeKey: `reverse:${grant.id}`,
      createdAt: new Date().toISOString(),
    });
    const res = await reverse(grant.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("already_reversed");
    expect((await progressOf(progressRow.id))?.status).toBe("completed");
  });

  test("取り消し → 再承認で、dedupe_key が grant:<id>:2 になり、点数は再承認した時点の配点", async () => {
    const { admin, member, task, progressRow, grant } = await approved(30);
    expect((await reverse(grant.id, admin.cookie)).status).toBe(200);
    await db.update(tasks).set({ rewardPoints: 50 }).where(eq(tasks.id, task.id));

    const res = await approve(progressRow.id, admin.cookie);
    expect(res.status).toBe(200);
    const { entry } = (await res.json()) as AdminApproveResponse;
    expect(entry.points).toBe(50);
    const [row] = await db.select().from(pointEntries).where(eq(pointEntries.id, entry.id));
    expect(row?.dedupeKey).toBe(`grant:${progressRow.id}:2`);
    expect((await progressOf(progressRow.id))?.status).toBe("completed");
    // 30 − 30 + 50
    expect(await totalOf(member.user.id)).toBe(50);
  });

  test("配点を変えたあとの取り消しは、元の付与の点数を反転する", async () => {
    const { admin, member, task, grant } = await approved(30);
    await db.update(tasks).set({ rewardPoints: 80, title: "改名後" }).where(eq(tasks.id, task.id));
    const body = (await (await reverse(grant.id, admin.cookie)).json()) as AdminReverseResponse;
    expect(body.entry).toMatchObject({ points: -30, taskTitle: task.title });
    expect(await totalOf(member.user.id)).toBe(0);
  });

  test("取り消し → 再承認のあとに届いた古い取り消しは、新しい付与を消さない", async () => {
    const { admin, member, progressRow, grant } = await approved(30);
    expect((await reverse(grant.id, admin.cookie)).status).toBe(200);
    const regrant = (await (
      await approve(progressRow.id, admin.cookie)
    ).json()) as AdminApproveResponse;

    const stale = await reverse(grant.id, admin.cookie);
    expect(stale.status).toBe(409);
    expect(await errorOf(stale)).toBe("already_reversed");
    const reversed = await db
      .select()
      .from(pointEntries)
      .where(eq(pointEntries.reversesEntryId, regrant.entry.id));
    expect(reversed).toEqual([]);
    expect((await progressOf(progressRow.id))?.status).toBe("completed");
    expect(await totalOf(member.user.id)).toBe(30);
  });

  test("進捗が完了でなければ取り消せない（409 invalid_state）", async () => {
    // 付与の行はあるのに進捗が完了でない状態は API からは作れないので、DB に直接入れる
    const { admin, progressRow } = await setUp("submitted");
    const grant = await insertGrant(progressRow, 30);
    const res = await reverse(grant.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("invalid_state");
    expect((await entriesOf(progressRow.id)).filter((e) => e.reason === "reversal")).toEqual([]);
  });

  test("取り消しの行を指定すると 409（not_reversible）", async () => {
    const { admin, progressRow } = await setUp("completed");
    const grant = await insertGrant(progressRow, 30);
    const reversal = await insertReversal(grant);
    const res = await reverse(reversal.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toBe("not_reversible");
  });

  test("運営は自分の分の承認を取り消せない（403 own_progress）", async () => {
    const admin = await loginAsAdmin();
    const other = await loginAsAdmin();
    const task = await taskWith(30);
    const row = await insertProgress(task.id, admin.user.id, "submitted");
    const { entry } = (await (await approve(row.id, other.cookie)).json()) as AdminApproveResponse;

    const res = await reverse(entry.id, admin.cookie);
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toBe("own_progress");
    expect((await progressOf(row.id))?.status).toBe("completed");
    expect(await totalOf(admin.user.id)).toBe(30);
  });

  test("存在しない行は 404", async () => {
    const admin = await loginAsAdmin();
    const res = await reverse(MISSING_ID, admin.cookie);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toBe("not_found");
  });
});

describe("GET /api/admin/submissions（承認待ちの一覧）", () => {
  test("承認待ちだけを、判定の依頼が古い順に返す", async () => {
    const admin = await loginAsAdmin();
    const alice = await login({ name: "アリス", avatarUrl: "https://example.com/a.png" });
    const bob = await loginAsMember();
    const task = await taskWith(25, "写真を撮る");
    const newer = await insertProgress(task.id, alice.user.id, "submitted");
    const older = await insertProgress(task.id, bob.user.id, "submitted");
    const otherTask = await taskWith(10);
    const inProgress = await insertProgress(otherTask.id, alice.user.id, "in_progress");
    // 依頼の日時（updated_at）をずらす。参加した日時（created_at）とは逆の順にする
    await db
      .update(progress)
      .set({ createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-10T00:00:00.000Z" })
      .where(eq(progress.id, newer.id));
    await db
      .update(progress)
      .set({ createdAt: "2026-12-05T00:00:00.000Z", updatedAt: "2026-12-09T00:00:00.000Z" })
      .where(eq(progress.id, older.id));

    const res = await send("GET", "/api/admin/submissions", admin.cookie);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as AdminSubmissionsResponse;
    const ids = items.map((item) => item.progressId);
    expect(ids).not.toContain(inProgress.id);
    expect(ids.indexOf(older.id)).toBeLessThan(ids.indexOf(newer.id));
    expect(items.find((item) => item.progressId === newer.id)).toEqual({
      progressId: newer.id,
      user: {
        id: alice.user.id,
        githubUsername: alice.user.githubUsername,
        name: "アリス",
        avatarUrl: "https://example.com/a.png",
      },
      task: {
        id: task.id,
        title: "写真を撮る",
        type: "growth",
        rewardPoints: 25,
        submissionMethod: "discord",
      },
      joinedAt: "2026-12-01T00:00:00.000Z",
      submittedAt: "2026-12-10T00:00:00.000Z",
    });
  });

  test("承認すると一覧から消える", async () => {
    const { admin, progressRow } = await setUp();
    const before = (await (
      await send("GET", "/api/admin/submissions", admin.cookie)
    ).json()) as AdminSubmissionsResponse;
    expect(before.items.map((item) => item.progressId)).toContain(progressRow.id);
    await approve(progressRow.id, admin.cookie);
    const after = (await (
      await send("GET", "/api/admin/submissions", admin.cookie)
    ).json()) as AdminSubmissionsResponse;
    expect(after.items.map((item) => item.progressId)).not.toContain(progressRow.id);
  });
});

describe("GET /api/admin/tasks/:taskId/participants（タスクの参加者）", () => {
  test("参加中・承認待ち・完了を参加した順に返し、完了には有効な付与を付ける。外れた人は出さない", async () => {
    const admin = await loginAsAdmin();
    const task = await taskWith(40, "紹介文を書く");
    const [a, b, c, d] = await Promise.all([1, 2, 3, 4].map(() => loginAsMember()));
    const doing = await insertProgress(task.id, a!.user.id, "in_progress");
    const waiting = await insertProgress(task.id, b!.user.id, "submitted");
    const done = await insertProgress(task.id, c!.user.id, "submitted");
    const left = await insertProgress(task.id, d!.user.id, "released");
    const times = [doing, waiting, done, left].map((row, i) => ({
      id: row.id,
      createdAt: `2026-12-0${i + 1}T00:00:00.000Z`,
    }));
    for (const { id, createdAt } of times) {
      await db.update(progress).set({ createdAt }).where(eq(progress.id, id));
    }
    // 完了: 承認 → 取り消し → 再承認。有効な付与は再承認の行だけ
    const first = (await (await approve(done.id, admin.cookie)).json()) as AdminApproveResponse;
    await reverse(first.entry.id, admin.cookie);
    const second = (await (await approve(done.id, admin.cookie)).json()) as AdminApproveResponse;
    // 承認待ち: 承認 → 取り消し。取り消された付与は出さない
    const undone = (await (await approve(waiting.id, admin.cookie)).json()) as AdminApproveResponse;
    await reverse(undone.entry.id, admin.cookie);

    const res = await send("GET", `/api/admin/tasks/${task.id}/participants`, admin.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminParticipantsResponse;
    expect(body.task).toEqual({
      id: task.id,
      title: "紹介文を書く",
      description: task.description,
      type: "growth",
      rewardPoints: 40,
      submissionMethod: "discord",
      status: "open",
      closedReasons: [],
    });
    // 外れた人は、参加者とは別の配列で返す（中身は admin-approval-info.test.ts で確かめる）
    expect(body.released.map((item) => item.progressId)).toEqual([left.id]);
    expect(body.participants.map((p) => [p.progressId, p.status])).toEqual([
      [doing.id, "in_progress"],
      [waiting.id, "submitted"],
      [done.id, "completed"],
    ]);
    expect(body.participants[0]).toMatchObject({
      user: { id: a!.user.id, githubUsername: a!.user.githubUsername },
      joinedAt: "2026-12-01T00:00:00.000Z",
      grant: null,
      hasSubmission: false,
    });
    expect(body.participants[1]?.grant).toBeNull();
    expect(body.participants[2]?.grant).toEqual({
      entryId: second.entry.id,
      points: 40,
      createdAt: second.entry.createdAt,
    });
  });

  test("募集の状態の理由を返す。定員は外れた人を除いて数え、締め切りはいまの時刻と比べる", async () => {
    const admin = await loginAsAdmin();
    const [a, b] = await Promise.all([1, 2].map(() => loginAsMember()));
    /** 種類を貢献にして、定員・締め切り・状態を決めたタスク */
    const taskOf = async (values: Partial<typeof tasks.$inferInsert>) => {
      const task = await taskWith(10);
      await db
        .update(tasks)
        .set({ type: "contribution", ...values })
        .where(eq(tasks.id, task.id));
      return task;
    };
    const reasonsOf = async (taskId: string) => {
      const res = await send("GET", `/api/admin/tasks/${taskId}/participants`, admin.cookie);
      expect(res.status).toBe(200);
      return ((await res.json()) as AdminParticipantsResponse).task.closedReasons;
    };
    const hour = 60 * 60 * 1000;
    const future = new Date(Date.now() + hour).toISOString();
    const past = new Date(Date.now() - hour).toISOString();

    // 定員 1 人に 1 人が参加中なら満員。外れた人は数えない
    const full = await taskOf({ capacity: 1, closesAt: future });
    await insertProgress(full.id, a!.user.id, "in_progress");
    await insertProgress(full.id, b!.user.id, "released");
    expect(await reasonsOf(full.id)).toEqual(["capacity_reached"]);

    // 定員 2 人に 1 人なら、まだ募集中
    const room = await taskOf({ capacity: 2, closesAt: future });
    await insertProgress(room.id, a!.user.id, "submitted");
    await insertProgress(room.id, b!.user.id, "released");
    expect(await reasonsOf(room.id)).toEqual([]);

    // 完了した人（承認して付与の行がある）も、定員の数に入る。承認待ち 1 人 + 完了 1 人で定員 2 人は満員
    const withDone = await taskOf({ capacity: 2, closesAt: future });
    await insertProgress(withDone.id, a!.user.id, "submitted");
    const done = await insertProgress(withDone.id, b!.user.id, "submitted");
    expect((await approve(done.id, admin.cookie)).status).toBe(200);
    const res = await send("GET", `/api/admin/tasks/${withDone.id}/participants`, admin.cookie);
    const body = (await res.json()) as AdminParticipantsResponse;
    // 参加した日時が同じミリ秒になりうるので、並び順には頼らない
    expect(body.participants.map((p) => p.status).sort()).toEqual(["completed", "submitted"]);
    expect(body.participants.find((p) => p.status === "completed")?.grant).not.toBeNull();
    expect(body.task.closedReasons).toEqual(["capacity_reached"]);

    // 締め切りを過ぎたもの、手動で終了したもの。当てはまる理由はすべて返す
    expect(await reasonsOf((await taskOf({ closesAt: past })).id)).toEqual(["deadline_passed"]);
    expect(await reasonsOf((await taskOf({ status: "closed", closesAt: past })).id)).toEqual([
      "manual",
      "deadline_passed",
    ]);
  });

  test("存在しないタスクは 404", async () => {
    const admin = await loginAsAdmin();
    const res = await send("GET", `/api/admin/tasks/${MISSING_ID}/participants`, admin.cookie);
    expect(res.status).toBe(404);
    expect(await errorOf(res)).toBe("not_found");
  });
});

describe("GET /api/admin/recent-grants（最近の承認）", () => {
  /**
   * 付与の日時を書き換える。2 件の承認が同じミリ秒になると並びが ID で決まってしまうので、日時をはっきりずらす。
   * 同じファイルのほかのテストの付与（いまの日時）より新しくし、上限の 20 件に必ず入るようにする
   */
  const setCreatedAt = (entryId: string, createdAt: string) =>
    db.update(pointEntries).set({ createdAt }).where(eq(pointEntries.id, entryId));

  test("有効な付与だけを新しい順に返し、取り消されたものは出さない", async () => {
    const first = await approved(10);
    const second = await approved(20);
    const undone = await approved(30);
    await reverse(undone.grant.id, undone.admin.cookie);
    await setCreatedAt(first.grant.id, "2099-01-01T00:00:00.000Z");
    await setCreatedAt(second.grant.id, "2099-01-02T00:00:00.000Z");

    const res = await send("GET", "/api/admin/recent-grants", first.admin.cookie);
    expect(res.status).toBe(200);
    const { items } = (await res.json()) as AdminRecentGrantsResponse;
    const ids = items.map((item) => item.entryId);
    expect(ids).not.toContain(undone.grant.id);
    expect(ids).toContain(first.grant.id);
    expect(ids.indexOf(second.grant.id)).toBeLessThan(ids.indexOf(first.grant.id));
    expect(items.find((item) => item.entryId === second.grant.id)).toEqual({
      entryId: second.grant.id,
      points: 20,
      createdAt: "2099-01-02T00:00:00.000Z",
      progressId: second.progressRow.id,
      taskId: second.task.id,
      taskTitle: second.task.title,
      submissionMethod: "discord",
      user: {
        id: second.member.user.id,
        githubUsername: second.member.user.githubUsername,
        name: null,
        avatarUrl: null,
      },
    });
  });

  test("同じ日時の付与は、ID の降順に並ぶ", async () => {
    const admin = await loginAsAdmin();
    const sameTime = "2099-02-01T00:00:00.000Z";
    const grants = [];
    for (let i = 0; i < 3; i++) {
      const member = await loginAsMember();
      const task = await taskWith(10);
      const row = await insertProgress(task.id, member.user.id, "completed");
      grants.push(await insertGrant(row, 10, { createdAt: sameTime }));
    }

    const { items } = (await (
      await send("GET", "/api/admin/recent-grants", admin.cookie)
    ).json()) as AdminRecentGrantsResponse;
    const ids = items.filter((item) => item.createdAt === sameTime).map((item) => item.entryId);
    // SQLite の文字列の比べ方（バイト順）と同じ並びにするため、localeCompare ではなく < で比べる
    const expected = grants.map((grant) => grant.id).sort((a, b) => (a < b ? 1 : -1));
    expect(ids).toEqual(expected);
  });
});

test("isUniqueError は cause の中の一意制約のエラーも見つける", () => {
  const inner = new Error("D1_ERROR: UNIQUE constraint failed: point_entries.dedupe_key");
  expect(isUniqueError(new Error("Failed query", { cause: inner }))).toBe(true);
  expect(isUniqueError(new Error("FOREIGN KEY constraint failed"))).toBe(false);
});
