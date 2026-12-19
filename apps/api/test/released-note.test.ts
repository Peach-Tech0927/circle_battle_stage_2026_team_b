import type { MemberTaskDetail, MySummaryResponse } from "@app/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import { MAX_BODY_BYTES } from "../src/body-limit";
import { progress, sessions, tasks } from "../src/db/schema";
import {
  insertMany,
  insertProgress,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
  sendJson,
} from "./helpers";
import { freezeTime, insertTask } from "./points-helpers";

// 非承認・「参加から外す」で、外された本人に理由と取り消されたことを伝える（#65）。
// 理由は reject の本文で受け取り、状態と同じ条件付き UPDATE で progress.released_note に書く。
// メンバーの中で見られるのは外された本人だけで、タスクの詳細の adminRelease とマイページの adminReleasedTasks（理由なし）で返す

const db = drizzle(env.DB);
const HOUR = 60 * 60 * 1000;

afterEach(() => vi.useRealTimers());

/** 本文なしの POST（いままでの呼び出し方） */
const postEmpty = (path: string, cookie: string) =>
  request(path, { method: "POST", headers: { Cookie: cookie } });

const rejectPath = (progressId: string) => `/api/admin/progress/${progressId}/reject`;
const rejectWith = (progressId: string, body: unknown, cookie: string) =>
  sendJson("POST", rejectPath(progressId), body, cookie);

const noteOf = async (progressId: string) =>
  (await db.select().from(progress).where(eq(progress.id, progressId)))[0]?.releasedNote;

/** メンバーが参加中のタスクを用意する */
async function setUp(status: "in_progress" | "submitted" = "in_progress") {
  const admin = await loginAsAdmin();
  const member = await loginAsMember();
  const task = await insertTask("部室の掃除");
  const row = await insertProgress(task.id, member.user.id, status);
  return { admin, member, task, progressRow: row };
}

async function detailOf(taskId: string, cookie: string) {
  const res = await send("GET", `/api/tasks/${taskId}`, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as MemberTaskDetail;
}

async function summaryOf(cookie: string) {
  const res = await send("GET", "/api/me/summary", cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as MySummaryResponse;
}

describe("POST /api/admin/progress/:progressId/reject の本文（理由）", () => {
  test("本文なしの POST はいままでどおり通り、理由なし（null）になる", async () => {
    const { admin, progressRow } = await setUp();
    const res = await postEmpty(rejectPath(progressRow.id), admin.cookie);
    expect(res.status).toBe(200);
    expect(await noteOf(progressRow.id)).toBeNull();
  });

  test.each([
    ["{}", {}],
    ["reason が空文字", { reason: "" }],
    ["reason が null", { reason: null }],
    ["reason が空白と改行だけ", { reason: " \r\n\t　" }],
  ])("%s なら理由なし（null）で通る", async (_, body) => {
    const { admin, progressRow } = await setUp();
    const res = await rejectWith(progressRow.id, body, admin.cookie);
    expect(res.status).toBe(200);
    expect(await noteOf(progressRow.id)).toBeNull();
  });

  test("理由は整えて（改行をそろえ、前後の空白を取り、NFC）保存する。絵文字も残る", async () => {
    const { admin, progressRow } = await setUp("submitted");
    const res = await rejectWith(
      progressRow.id,
      { reason: "  提出物が見つかりませんでした。\r\nもう一度 cafe\u0301 で 🍑\n " },
      admin.cookie,
    );
    expect(res.status).toBe(200);
    expect(await noteOf(progressRow.id)).toBe(
      "提出物が見つかりませんでした。\nもう一度 caf\u00e9 で 🍑",
    );
  });

  test("200 文字ちょうどは通り、201 文字は 400 invalid_input で何も変わらない", async () => {
    const ok = await setUp();
    expect(
      (await rejectWith(ok.progressRow.id, { reason: "あ".repeat(200) }, ok.admin.cookie)).status,
    ).toBe(200);
    expect(await noteOf(ok.progressRow.id)).toBe("あ".repeat(200));

    const ng = await setUp();
    const res = await rejectWith(ng.progressRow.id, { reason: "あ".repeat(201) }, ng.admin.cookie);
    expect(res.status).toBe(400);
    const body = (await res.json()) as {
      error: string;
      issues: { path: string[]; message: string }[];
    };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => [issue.path, issue.message])).toEqual([
      [["reason"], "理由は200文字以内にしてください"],
    ]);
    const after = (await db.select().from(progress).where(eq(progress.id, ng.progressRow.id)))[0];
    expect(after).toMatchObject({
      status: "in_progress",
      releasedReason: null,
      releasedNote: null,
    });
  });

  test("禁止の制御文字・見えない文字だけの理由は 400 で、外さない", async () => {
    for (const reason of ["理由\u0000です", "理由\u202eです", "\u200b"]) {
      const { admin, progressRow } = await setUp();
      const res = await rejectWith(progressRow.id, { reason }, admin.cookie);
      expect(res.status).toBe(400);
      expect(
        (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0]?.status,
      ).toBe("in_progress");
    }
  });

  test("JSON の Content-Type だけ付いて本文がゼロバイトなら、本文なしと同じく理由なしで通る", async () => {
    const { admin, progressRow } = await setUp();
    const res = await request(rejectPath(progressRow.id), {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
    });
    expect(res.status).toBe(200);
    const after = (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0];
    expect(after).toMatchObject({
      status: "released",
      releasedReason: "admin",
      releasedNote: null,
    });
  });

  test("JSON の Content-Type で本文が空白だけなら、400 invalid_json で外さない", async () => {
    const { admin, progressRow } = await setUp();
    const res = await request(rejectPath(progressRow.id), {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: " \n ",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_json" });
    expect(
      (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0]?.status,
    ).toBe("in_progress");
  });

  test("JSON として読めない本文は 400 invalid_json で、外さない", async () => {
    const { admin, progressRow } = await setUp();
    const res = await request(rejectPath(progressRow.id), {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_json" });
    expect(
      (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0]?.status,
    ).toBe("in_progress");
  });

  test.each([
    ["配列の本文", ["理由"]],
    ["数値の本文", 1],
    ["null の本文", null],
    ["数値の reason", { reason: 1 }],
    ["配列の reason", { reason: ["理由"] }],
    ["知らない項目", { reason: "理由", note: "x" }],
  ])("%s は 400 invalid_input で、外さない（黙って理由なしにしない）", async (_, body) => {
    const { admin, progressRow } = await setUp();
    const res = await rejectWith(progressRow.id, body, admin.cookie);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_input");
    expect(
      (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0]?.status,
    ).toBe("in_progress");
  });

  test("JSON でない Content-Type で本文を送ると 415 で、外さない", async () => {
    const { admin, progressRow } = await setUp();
    const res = await request(rejectPath(progressRow.id), {
      method: "POST",
      headers: { "Content-Type": "text/plain", Cookie: admin.cookie },
      body: JSON.stringify({ reason: "理由" }),
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ ok: false, error: "unsupported_media_type" });
    expect(
      (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0]?.status,
    ).toBe("in_progress");
  });

  test("64KB を超える本文は 413", async () => {
    const { admin, progressRow } = await setUp();
    const res = await rejectWith(
      progressRow.id,
      { reason: "a".repeat(MAX_BODY_BYTES) },
      admin.cookie,
    );
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: "payload_too_large" });
  });

  test("先に承認されていたら 409 で、理由は残らない", async () => {
    const { admin, progressRow } = await setUp("submitted");
    expect(
      (await postEmpty(`/api/admin/progress/${progressRow.id}/approve`, admin.cookie)).status,
    ).toBe(200);
    const res = await rejectWith(progressRow.id, { reason: "遅れて届いた理由" }, admin.cookie);
    expect(res.status).toBe(409);
    expect(await noteOf(progressRow.id)).toBeNull();
  });

  test("先にメンバーが辞退していたら 409 で、理由は残らない", async () => {
    const { admin, member, task, progressRow } = await setUp();
    expect(
      (await send("DELETE", `/api/tasks/${task.id}/participation`, member.cookie)).status,
    ).toBe(200);
    const res = await rejectWith(progressRow.id, { reason: "遅れて届いた理由" }, admin.cookie);
    expect(res.status).toBe(409);
    const after = (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0];
    expect(after).toMatchObject({
      status: "released",
      releasedReason: "member",
      releasedNote: null,
    });
  });

  test("承認と同時に押されて負けたら、理由は残らない", async () => {
    const { admin, progressRow } = await setUp("submitted");
    const other = await loginAsAdmin();
    const [approveRes, rejectRes] = await Promise.all([
      postEmpty(`/api/admin/progress/${progressRow.id}/approve`, other.cookie),
      rejectWith(progressRow.id, { reason: "同時の理由" }, admin.cookie),
    ]);
    const after = (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0];
    if (approveRes.status === 200) {
      expect(rejectRes.status).toBe(409);
      expect(after).toMatchObject({ status: "completed", releasedNote: null });
    } else {
      expect(rejectRes.status).toBe(200);
      expect(after).toMatchObject({ status: "released", releasedNote: "同時の理由" });
    }
  });

  test("DB の CHECK: 本人の辞退や外れていない行には理由を入れられない", async () => {
    const { progressRow } = await setUp();
    await expect(
      env.DB.prepare("UPDATE progress SET released_note = 'x' WHERE id = ?1")
        .bind(progressRow.id)
        .run(),
    ).rejects.toThrow(/progress_released_note/);
    await expect(
      env.DB.prepare(
        "UPDATE progress SET status = 'released', released_reason = 'member', released_note = 'x' WHERE id = ?1",
      )
        .bind(progressRow.id)
        .run(),
    ).rejects.toThrow(/progress_released_note/);
    await expect(
      env.DB.prepare(
        "UPDATE progress SET status = 'released', released_reason = 'admin', released_note = '' WHERE id = ?1",
      )
        .bind(progressRow.id)
        .run(),
    ).rejects.toThrow(/progress_released_note/);
  });
});

describe("外された本人への知らせ（タスクの詳細の adminRelease、マイページの adminReleasedTasks）", () => {
  test("外された本人の詳細に、外された日時と理由が出る。myProgress は null のまま", async () => {
    const { admin, member, task, progressRow } = await setUp();
    expect(
      (await rejectWith(progressRow.id, { reason: "提出が\n確認できません" }, admin.cookie)).status,
    ).toBe(200);
    const detail = await detailOf(task.id, member.cookie);
    const row = (await db.select().from(progress).where(eq(progress.id, progressRow.id)))[0];
    expect(detail.myProgress).toBeNull();
    expect(detail.adminRelease).toEqual({
      releasedAt: row?.updatedAt,
      note: "提出が\n確認できません",
    });

    const summary = await summaryOf(member.cookie);
    expect(summary.adminReleasedTasks).toEqual([
      {
        progressId: progressRow.id,
        task: { id: task.id, title: "部室の掃除" },
        releasedAt: row?.updatedAt,
      },
    ]);
  });

  test("理由を書かなかったら note は null", async () => {
    const { admin, member, task, progressRow } = await setUp();
    expect((await postEmpty(rejectPath(progressRow.id), admin.cookie)).status).toBe(200);
    expect((await detailOf(task.id, member.cookie)).adminRelease?.note).toBeNull();
  });

  test("理由は、ほかのメンバー・タスクの一覧・/api/users/:userId に出ない。運営には参加者の一覧でだけ出る", async () => {
    const SECRET = "ほかの人には見せない理由";
    const { admin, member, task, progressRow } = await setUp("submitted");
    expect((await rejectWith(progressRow.id, { reason: SECRET }, admin.cookie)).status).toBe(200);
    const other = await loginAsMember();

    // ほかのメンバーの詳細には知らせ自体が出ない
    expect((await detailOf(task.id, other.cookie)).adminRelease).toBeNull();

    const paths: [string, string][] = [
      [`/api/tasks/${task.id}`, other.cookie],
      ["/api/tasks", member.cookie],
      ["/api/tasks", other.cookie],
      [`/api/users/${member.user.id}`, other.cookie],
      [`/api/users/${member.user.id}`, member.cookie],
      ["/api/me/summary", member.cookie],
      ["/api/admin/submissions", admin.cookie],
      ["/api/admin/recent-grants", admin.cookie],
      ["/api/admin/members", admin.cookie],
    ];
    for (const [path, cookie] of paths) {
      const res = await send("GET", path, cookie);
      expect(res.status, path).toBe(200);
      const text = await res.text();
      expect(text, path).not.toContain(SECRET);
    }
    // 運営は、参加者の一覧の「外れた記録」で見られる（#78）。メンバーはこの API を呼べない
    const participantsPath = `/api/admin/tasks/${task.id}/participants`;
    expect(await (await send("GET", participantsPath, admin.cookie)).text()).toContain(SECRET);
    expect((await send("GET", participantsPath, other.cookie)).status).toBe(403);
    // 一覧の項目には adminRelease がない
    const list = (await (await send("GET", "/api/tasks", member.cookie)).json()) as {
      items: Record<string, unknown>[];
    };
    expect(list.items.find((item) => item.id === task.id)).not.toHaveProperty("adminRelease");
  });

  test("参加し直すと知らせは消え、そのあと自分で辞退しても戻らない", async () => {
    const { admin, member, task, progressRow } = await setUp();
    expect((await rejectWith(progressRow.id, { reason: "理由" }, admin.cookie)).status).toBe(200);
    expect((await detailOf(task.id, member.cookie)).adminRelease).not.toBeNull();

    expect((await send("GET", `/api/tasks/${task.id}`, member.cookie)).status).toBe(200);
    const join = await request(`/api/tasks/${task.id}/participation`, {
      method: "POST",
      headers: { Cookie: member.cookie },
    });
    expect(join.status).toBe(201);
    const joined = await detailOf(task.id, member.cookie);
    expect(joined.myProgress?.status).toBe("in_progress");
    expect(joined.adminRelease).toBeNull();
    expect((await summaryOf(member.cookie)).adminReleasedTasks).toEqual([]);

    expect(
      (await send("DELETE", `/api/tasks/${task.id}/participation`, member.cookie)).status,
    ).toBe(200);
    const left = await detailOf(task.id, member.cookie);
    expect(left.myProgress).toBeNull();
    expect(left.adminRelease).toBeNull();
    expect((await summaryOf(member.cookie)).adminReleasedTasks).toEqual([]);
  });

  test("参加し直して、また運営に外されたら、新しいほうの理由が出る", async () => {
    const { admin, member, task, progressRow } = await setUp();
    expect((await rejectWith(progressRow.id, { reason: "1 回目" }, admin.cookie)).status).toBe(200);
    const join = await request(`/api/tasks/${task.id}/participation`, {
      method: "POST",
      headers: { Cookie: member.cookie },
    });
    const second = (await join.json()) as { id: string };
    expect((await rejectWith(second.id, { reason: "2 回目" }, admin.cookie)).status).toBe(200);
    expect((await detailOf(task.id, member.cookie)).adminRelease?.note).toBe("2 回目");
    const summary = await summaryOf(member.cookie);
    expect(summary.adminReleasedTasks.map((item) => item.progressId)).toEqual([second.id]);
  });

  test("自分で辞退しただけなら知らせは出ない", async () => {
    const { member, task } = await setUp();
    expect(
      (await send("DELETE", `/api/tasks/${task.id}/participation`, member.cookie)).status,
    ).toBe(200);
    expect((await detailOf(task.id, member.cookie)).adminRelease).toBeNull();
    expect((await summaryOf(member.cookie)).adminReleasedTasks).toEqual([]);
  });

  test("外されてからちょうど 720 時間までは出て、1 ミリ秒でも過ぎたら出ない", async () => {
    const NOW = "2026-12-19T03:00:00.000Z";
    freezeTime(NOW);
    const member = await loginAsMember();
    const edge = await insertTask("ちょうど 30 日前");
    const old = await insertTask("30 日と 1 ミリ秒前");
    const edgeAt = new Date(Date.parse(NOW) - 720 * HOUR).toISOString();
    const oldAt = new Date(Date.parse(NOW) - 720 * HOUR - 1).toISOString();
    const edgeRow = await insertProgress(edge.id, member.user.id, "released");
    const oldRow = await insertProgress(old.id, member.user.id, "released");
    await db
      .update(progress)
      .set({ createdAt: edgeAt, updatedAt: edgeAt })
      .where(eq(progress.id, edgeRow.id));
    await db
      .update(progress)
      .set({ createdAt: oldAt, updatedAt: oldAt })
      .where(eq(progress.id, oldRow.id));

    expect((await detailOf(edge.id, member.cookie)).adminRelease).toEqual({
      releasedAt: edgeAt,
      note: null,
    });
    expect((await detailOf(old.id, member.cookie)).adminRelease).toBeNull();
    expect((await summaryOf(member.cookie)).adminReleasedTasks.map((item) => item.task.id)).toEqual(
      [edge.id],
    );
  });

  test("マイページは外された日時の新しい順に 20 件までで、21 件目は切る", async () => {
    const NOW = "2026-12-19T03:00:00.000Z";
    freezeTime(NOW);
    const member = await loginAsMember();
    const base = Date.parse(NOW);
    const taskRows = Array.from({ length: 21 }, (_, i) => ({
      id: crypto.randomUUID(),
      title: `タスク${i}`,
      description: "説明",
      rewardPoints: 10,
      createdAt: NOW,
      updatedAt: NOW,
      type: "growth" as const,
    }));
    await insertMany(tasks, taskRows);
    // i が大きいほど新しく外された
    const progressRows = taskRows.map((task, i) => {
      const at = new Date(base - (21 - i) * HOUR).toISOString();
      return {
        id: crypto.randomUUID(),
        taskId: task.id,
        userId: member.user.id,
        status: "released" as const,
        releasedReason: "admin" as const,
        createdAt: at,
        updatedAt: at,
      };
    });
    await insertMany(progress, progressRows);

    const items = (await summaryOf(member.cookie)).adminReleasedTasks;
    expect(items).toHaveLength(20);
    expect(items.map((item) => item.task.title)).toEqual(
      Array.from({ length: 20 }, (_, i) => `タスク${20 - i}`),
    );
  });

  test("無効化で外れた参加は、解除してログインし直したあとに理由なしで出る", async () => {
    const { admin, member, task } = await setUp("submitted");
    expect(
      (await postEmpty(`/api/admin/members/${member.user.id}/disable`, admin.cookie)).status,
    ).toBe(200);
    expect(
      (await postEmpty(`/api/admin/members/${member.user.id}/enable`, admin.cookie)).status,
    ).toBe(200);

    // 無効化でセッションは消えているので、ログインし直した状態を作る
    const token = randomToken();
    await db.insert(sessions).values({
      id: await sha256Hex(token),
      userId: member.user.id,
      expiresAt: Math.floor(Date.now() / 1000) + 60 * 60,
      createdAt: new Date().toISOString(),
    });
    const cookie = `session=${token}`;

    const detail = await detailOf(task.id, cookie);
    expect(detail.adminRelease).toMatchObject({ note: null });
    expect((await summaryOf(cookie)).adminReleasedTasks.map((item) => item.task.id)).toEqual([
      task.id,
    ]);
  });

  test("知らせの対象は本人のそのタスクの分だけ（ほかのタスクの理由が混ざらない）", async () => {
    const { admin, member, task, progressRow } = await setUp();
    const otherTask = await insertTask("ほかのタスク");
    const otherRow = await insertProgress(otherTask.id, member.user.id);
    expect((await rejectWith(progressRow.id, { reason: "A の理由" }, admin.cookie)).status).toBe(
      200,
    );
    expect((await rejectWith(otherRow.id, { reason: "B の理由" }, admin.cookie)).status).toBe(200);
    expect((await detailOf(task.id, member.cookie)).adminRelease?.note).toBe("A の理由");
    expect((await detailOf(otherTask.id, member.cookie)).adminRelease?.note).toBe("B の理由");
  });
});
