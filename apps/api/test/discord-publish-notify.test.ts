import { env } from "cloudflare:workers";
import { afterEach, describe, expect, test, vi } from "vitest";
import { app } from "../src/index";
import { insertGrant, insertProgress, loginAsAdmin, loginAsMember } from "./helpers";
import { insertTask } from "./points-helpers";

// お知らせの作成と、open でのタスクの作成のときの、メンバー向けの Discord 通知（#61）。本物の Discord には送らない。
// discord-approval-notify.test.ts と同じく、リクエストごとに URL を足した env と、waitUntil を記録する executionCtx を渡し、
// globalThis.fetch を vi.spyOn で差し替える

const TOKEN = "test-token-not-real";
const WEBHOOK = `https://discord.com/api/webhooks/0/${TOKEN}`;
const ORIGIN = "http://localhost";
const DAY = 24 * 60 * 60 * 1000;

/** waitUntil に渡された promise を貯める、テスト用の executionCtx */
function fakeExecutionContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughOnException: () => {},
    props: {},
  };
  return { ctx, settle: () => Promise.all(pending) };
}

type Options = { webhook?: string | undefined; body?: unknown };

/**
 * 運営の操作を送り、応答と、応答のあとの処理（waitUntil）が終わるまで待つ。
 * webhook を省略すると URL を設定した状態、undefined を渡すと未設定の状態にする
 */
async function send(method: string, path: string, cookie: string, options: Options = {}) {
  const webhook = "webhook" in options ? options.webhook : WEBHOOK;
  const { ctx, settle } = fakeExecutionContext();
  const res = await app.request(
    `${ORIGIN}${path}`,
    {
      method,
      headers: {
        Cookie: cookie,
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    },
    { ...env, DISCORD_MEMBER_WEBHOOK_URL: webhook },
    ctx,
  );
  await settle();
  return res;
}

function mockFetch(
  respond: () => Promise<Response> = async () => new Response(null, { status: 204 }),
) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(respond);
}

function sentContents(spy: ReturnType<typeof mockFetch>) {
  return spy.mock.calls.map(
    ([, init]) => (JSON.parse(String(init?.body)) as { content: string }).content,
  );
}

const taskInput = (status: "open" | "closed") => ({
  title: "部室の掃除",
  description: "説明は Discord に流さない",
  rewardPoints: 30,
  status,
  capacity: 3,
  closesAt: new Date(Date.now() + 7 * DAY).toISOString(),
  type: "contribution",
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("お知らせの作成", () => {
  test("作成が成功したら、タイトルと詳細へのリンクを 1 回送る（本文は送らない）", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/notifications", admin.cookie, {
      body: { title: "部会のお知らせ", body: "本文は流さない" },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(WEBHOOK);
    expect(sentContents(spy)).toEqual([
      `📢 お知らせ「部会のお知らせ」が出ました\n${ORIGIN}/notifications/${id}`,
    ]);
  });

  test("入力の誤り（400）では送らない", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/notifications", admin.cookie, {
      body: { title: "", body: "b" },
    });
    expect(res.status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  test("編集・削除では送らない", async () => {
    const admin = await loginAsAdmin();
    const created = await send("POST", "/api/admin/notifications", admin.cookie, {
      webhook: undefined,
      body: { title: "t", body: "b" },
    });
    const { id } = (await created.json()) as { id: string };
    const spy = mockFetch();
    const edited = await send("PATCH", `/api/admin/notifications/${id}`, admin.cookie, {
      body: { title: "t2", body: "b2" },
    });
    expect(edited.status).toBe(200);
    const deleted = await send("DELETE", `/api/admin/notifications/${id}`, admin.cookie);
    expect(deleted.status).toBe(204);
    expect(spy).not.toHaveBeenCalled();
  });

  test("URL が未設定なら送らない", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/notifications", admin.cookie, {
      webhook: undefined,
      body: { title: "t", body: "b" },
    });
    expect(res.status).toBe(201);
    expect(spy).not.toHaveBeenCalled();
  });

  test("送信が失敗しても、作成は 201 で、ログに URL を出さない", async () => {
    mockFetch(async () => new Response("error", { status: 500 }));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/notifications", admin.cookie, {
      body: { title: "失敗", body: "b" },
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(
      await env.DB.prepare("SELECT id FROM notifications WHERE id = ?").bind(id).first(),
    ).not.toBeNull();
    const logged = errors.mock.calls.flat().map(String).join("\n");
    expect(logged).not.toContain(TOKEN);
  });
});

describe("タスクの作成", () => {
  test("open で作ったら、タイトル・配点とタスクへのリンクを 1 回送る（説明は送らない）", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/tasks", admin.cookie, { body: taskInput("open") });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(sentContents(spy)).toEqual([
      `🆕 新しいタスク「部室の掃除」（30 pt）が公開されました\n${ORIGIN}/tasks/${id}`,
    ]);
  });

  test("closed で作ったら送らない", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/tasks", admin.cookie, { body: taskInput("closed") });
    expect(res.status).toBe(201);
    expect(spy).not.toHaveBeenCalled();
  });

  test("送信が失敗しても、作成は 201 で、タスクと通知は残る", async () => {
    mockFetch(async () => Promise.reject(new TypeError(`fetch failed: ${WEBHOOK}`)));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const admin = await loginAsAdmin();
    const res = await send("POST", "/api/admin/tasks", admin.cookie, { body: taskInput("open") });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(
      await env.DB.prepare("SELECT kind FROM notifications WHERE task_id = ?").bind(id).first(),
    ).toEqual({ kind: "task_published" });
  });
});

describe("Discord に流さない通知", () => {
  test("非承認・参加から外す・承認の取り消しでは送らない", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const spy = mockFetch();

    const task1 = await insertTask("非承認");
    const submitted = await insertProgress(task1.id, member.user.id, "submitted");
    expect(
      (await send("POST", `/api/admin/progress/${submitted.id}/reject`, admin.cookie)).status,
    ).toBe(200);

    const task2 = await insertTask("外す");
    const inProgress = await insertProgress(task2.id, member.user.id, "in_progress");
    expect(
      (await send("POST", `/api/admin/progress/${inProgress.id}/reject`, admin.cookie)).status,
    ).toBe(200);

    const task3 = await insertTask("取り消し");
    const completed = await insertProgress(task3.id, member.user.id, "completed");
    const grant = await insertGrant(completed);
    expect(
      (await send("POST", `/api/admin/point-entries/${grant.id}/reverse`, admin.cookie)).status,
    ).toBe(200);

    expect(spy).not.toHaveBeenCalled();
    // 通知そのもの（ベル）は 3 件とも作られている
    const kinds = await env.DB.prepare(
      "SELECT kind FROM notifications WHERE recipient_id = ? ORDER BY seq",
    )
      .bind(member.user.id)
      .all();
    expect(kinds.results).toEqual([
      { kind: "rejected" },
      { kind: "removed" },
      { kind: "reversed" },
    ]);
  });
});
