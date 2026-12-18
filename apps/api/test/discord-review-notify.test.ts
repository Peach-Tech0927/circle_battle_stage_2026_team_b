import { env } from "cloudflare:workers";
import { afterEach, describe, expect, test, vi } from "vitest";
import { app } from "../src/index";
import { insertProgress, login } from "./helpers";
import { insertTask } from "./points-helpers";

// 「判定をお願いする」が押されたときの運営向けの Discord 通知（#28 の 7 節）。本物の Discord には送らない。
// discord-approval-notify.test.ts と同じく、リクエストごとに URL を足した env と、waitUntil を記録する executionCtx を渡し、
// globalThis.fetch を vi.spyOn で差し替える

const WEBHOOK = "https://discord.com/api/webhooks/0/test-token-not-real";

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

/**
 * メンバーの操作を送り、応答と、応答のあとの処理（waitUntil）が終わるまで待つ。
 * webhook に null を渡すと、URL が未設定の状態にする
 */
async function post(
  action: "submit" | "withdraw",
  taskId: string,
  cookie: string,
  webhook: string | null = WEBHOOK,
) {
  const { ctx, settle } = fakeExecutionContext();
  // 判定依頼は POST、取り下げは DELETE（どちらも /participation/submission）
  const res = await app.request(
    `/api/tasks/${taskId}/participation/submission`,
    { method: action === "submit" ? "POST" : "DELETE", headers: { Cookie: cookie } },
    { ...env, DISCORD_ADMIN_WEBHOOK_URL: webhook ?? undefined },
    ctx,
  );
  await settle();
  return res;
}

function mockFetch() {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async () => new Response(null, { status: 204 }));
}

/** Discord に届いたはずの本文 */
const sentContents = (spy: ReturnType<typeof mockFetch>) =>
  spy.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { content: string }).content);

async function setUp(name: string | null = "桃太郎") {
  const member = await login({ name });
  const task = await insertTask("部室の掃除");
  await insertProgress(task.id, member.user.id, "in_progress");
  return { member, task };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("判定をお願いしたときの運営向けの通知", () => {
  test("判定依頼が成功したら、運営向けの Webhook に、運営画面へのリンク付きで 1 回送る", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();

    const res = await post("submit", task.id, member.cookie);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(WEBHOOK);
    expect(sentContents(spy)).toEqual([
      "桃太郎 さんが『部室の掃除』の判定を待っています\nhttp://localhost/admin/submissions",
    ]);
  });

  test("名前がなければ GitHub のユーザー名で送る", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp(null);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(sentContents(spy)[0]).toContain(`${member.user.githubUsername} さんが`);
  });

  test("取り下げてから依頼し直すと、もう一度送る（取り下げでは送らない）", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test("状態が合わず 409 になったときは送らない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    spy.mockClear();

    // 承認待ちにもう一度判定依頼はできない
    expect((await post("submit", task.id, member.cookie)).status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
  });

  test("通知の送信が失敗しても、判定依頼は成功のまま", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      Promise.reject(new TypeError("fetch failed")),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, task } = await setUp();
    const res = await post("submit", task.id, member.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "submitted" });
    expect(errors).toHaveBeenCalled();
  });

  test("URL が未設定なら送らない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    expect((await post("submit", task.id, member.cookie, null)).status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });
});
