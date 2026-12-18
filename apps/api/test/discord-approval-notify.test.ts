import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type ProgressRow, pointEntries, progress, tasks } from "../src/db/schema";
import { app } from "../src/index";
import { insertGrant, insertProgress, login, loginAsAdmin } from "./helpers";
import { insertTask } from "./points-helpers";

// 承認が確定したときのメンバー向けの Discord 通知（#28 の 7 節）。本物の Discord には送らない。
// テスト用の bindings（vitest.config.ts）には Webhook の URL を入れない。入れると、ほかのテストの承認でも送ろうとするため。
// ここでは、リクエストごとに URL を足した env と、waitUntil を記録する executionCtx を渡し、
// globalThis.fetch を vi.spyOn で差し替える

const db = drizzle(env.DB);
const TOKEN = "test-token-not-real";
const WEBHOOK = `https://discord.com/api/webhooks/0/${TOKEN}`;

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
  return { ctx, settle: () => Promise.all(pending), pending };
}

type Options = { webhook?: string | undefined; withCtx?: boolean };

/**
 * 運営の操作を送り、応答と、応答のあとの処理（waitUntil）が終わるまで待つ
 * webhook を省略すると URL を設定した状態、undefined を渡すと未設定の状態にする
 */
async function post(path: string, cookie: string, options: Options = {}) {
  const webhook = "webhook" in options ? options.webhook : WEBHOOK;
  const testEnv = { ...env, DISCORD_MEMBER_WEBHOOK_URL: webhook };
  const { ctx, settle } = fakeExecutionContext();
  const res = await app.request(
    path,
    { method: "POST", headers: { Cookie: cookie } },
    testEnv,
    ctx,
  );
  await settle();
  return res;
}

const approve = (id: string, cookie: string, options?: Options) =>
  post(`/api/admin/progress/${id}/approve`, cookie, options);

/** Discord に届いたはずの本文 */
function sentBodies(spy: ReturnType<typeof mockFetch>) {
  return spy.mock.calls.map(
    ([, init]) => JSON.parse(String(init?.body)) as { content: string; allowed_mentions: unknown },
  );
}

function mockFetch(
  respond: () => Promise<Response> = async () => new Response(null, { status: 204 }),
) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(respond);
}

async function setUp(
  status: ProgressRow["status"] = "submitted",
  { name = "桃太郎", title = "部室の掃除", points = 30 } = {},
) {
  const admin = await loginAsAdmin();
  const member = await login({ name });
  const task = await insertTask(title);
  await db.update(tasks).set({ rewardPoints: points }).where(eq(tasks.id, task.id));
  const row = await insertProgress(task.id, member.user.id, status);
  return { admin, member, task, progressRow: row };
}

const progressOf = async (id: string) =>
  (await db.select().from(progress).where(eq(progress.id, id)))[0];
const entriesOf = (progressId: string) =>
  db.select().from(pointEntries).where(eq(pointEntries.progressId, progressId));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("承認したときのメンバー向けの通知", () => {
  test("テスト用の bindings には Webhook の URL が入っていない（ほかのテストから送らないため）", () => {
    expect(env.DISCORD_MEMBER_WEBHOOK_URL).toBeUndefined();
    expect(env.DISCORD_ADMIN_WEBHOOK_URL).toBeUndefined();
  });

  test("承認が成功したら、だれが・どのタスクを・何ポイントかを 1 回送る", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp("submitted", { points: 30 });
    const res = await approve(progressRow.id, admin.cookie);
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(WEBHOOK);
    expect(spy.mock.calls[0]?.[1]?.method).toBe("POST");
    expect(sentBodies(spy)).toEqual([
      {
        content: "桃太郎 さんが『部室の掃除』をクリアしました（+30pt）",
        allowed_mentions: { parse: [] },
      },
    ]);
  });

  test("名前がなければ GitHub のユーザー名で送る", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const member = await login({ name: null });
    const task = await insertTask("掃除");
    const row = await insertProgress(task.id, member.user.id, "submitted");
    expect((await approve(row.id, admin.cookie)).status).toBe(200);
    expect(sentBodies(spy)[0]?.content).toBe(
      `${member.user.githubUsername} さんが『掃除』をクリアしました（+10pt）`,
    );
  });

  test("名前やタスク名に @everyone があっても、メンションは送らない", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp("submitted", {
      name: "@everyone",
      title: "@here",
    });
    expect((await approve(progressRow.id, admin.cookie)).status).toBe(200);
    const [body] = sentBodies(spy);
    expect(body?.allowed_mentions).toEqual({ parse: [] });
    expect(body?.content).not.toContain("@everyone");
    expect(body?.content).not.toContain("@here");
  });

  test.each([
    ["例外を投げる", async () => Promise.reject(new TypeError(`fetch failed: ${WEBHOOK}`))],
    ["500 を返す", async () => new Response("error", { status: 500 })],
    ["429 を返す", async () => new Response("rate limited", { status: 429 })],
  ])(
    "送信が失敗（%s）しても、承認は 200 で、台帳と進捗は変わらず、ログに URL を出さない",
    async (_, respond) => {
      const spy = mockFetch(respond);
      const errors = vi.spyOn(console, "error").mockImplementation(() => {});
      const { admin, member, progressRow } = await setUp();
      const res = await approve(progressRow.id, admin.cookie);
      expect(res.status).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      const entries = await entriesOf(progressRow.id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ userId: member.user.id, points: 30, reason: "task" });
      expect((await progressOf(progressRow.id))?.status).toBe("completed");
      // 再送しない
      expect(spy).toHaveBeenCalledTimes(1);
      const logged = errors.mock.calls.flat().map(String).join("\n");
      expect(errors).toHaveBeenCalled();
      expect(logged).not.toContain("discord.com");
      expect(logged).not.toContain(TOKEN);
    },
  );

  test("送信が終わる前に承認は 200 を返し、そのあと送信が拒否されても台帳と進捗は変わらない", async () => {
    // 手で解決・拒否する fetch。呼ばれた時点ではまだ終わらない
    let rejectFetch: (reason: unknown) => void = () => {};
    const spy = vi.spyOn(globalThis, "fetch").mockImplementation(
      () =>
        new Promise<Response>((_resolve, reject) => {
          rejectFetch = reject;
        }),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { admin, member, progressRow } = await setUp();
    const { ctx, pending, settle } = fakeExecutionContext();
    const res = await app.request(
      `/api/admin/progress/${progressRow.id}/approve`,
      { method: "POST", headers: { Cookie: admin.cookie } },
      { ...env, DISCORD_MEMBER_WEBHOOK_URL: WEBHOOK },
      ctx,
    );
    // fetch はまだ終わっていないが、応答は返っている
    expect(res.status).toBe(200);
    expect(pending).toHaveLength(1);
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    rejectFetch(new TypeError(`fetch failed: ${WEBHOOK}`));
    await settle();
    const entries = await entriesOf(progressRow.id);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ userId: member.user.id, points: 30, reason: "task" });
    expect((await progressOf(progressRow.id))?.status).toBe("completed");
  });

  test("URL が未設定なら送らない", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp();
    const res = await approve(progressRow.id, admin.cookie, { webhook: undefined });
    expect(res.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });

  test("URL が空なら送らない（.dev.vars.example のまま）", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp();
    expect((await approve(progressRow.id, admin.cookie, { webhook: "" })).status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });

  test("Discord 以外の URL なら送らない", async () => {
    const spy = mockFetch();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { admin, progressRow } = await setUp();
    const res = await approve(progressRow.id, admin.cookie, {
      webhook: `https://evil.example/api/webhooks/0/${TOKEN}`,
    });
    expect(res.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });

  test("409 になった承認では送らない", async () => {
    // 差し替えは最初の承認より前に行う（本物の fetch を呼ばないため）
    const spy = mockFetch();
    const { admin, progressRow } = await setUp();
    expect((await approve(progressRow.id, admin.cookie)).status).toBe(200);
    spy.mockClear();
    // 完了済みをもう一度承認する
    const again = await approve(progressRow.id, admin.cookie);
    expect(again.status).toBe(409);
    // 同じ人・同じタスクに有効な付与がある
    const other = await setUp("completed");
    await insertGrant(other.progressRow, 30);
    await db
      .update(progress)
      .set({ status: "released", releasedReason: "admin" })
      .where(eq(progress.id, other.progressRow.id));
    const retry = await insertProgress(other.task.id, other.member.user.id, "submitted");
    expect((await approve(retry.id, other.admin.cookie)).status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
  });

  test("自分の分の承認（403）と、参加中の承認（409）では送らない", async () => {
    const spy = mockFetch();
    const admin = await loginAsAdmin();
    const task = await insertTask();
    const own = await insertProgress(task.id, admin.user.id, "submitted");
    expect((await approve(own.id, admin.cookie)).status).toBe(403);
    const { admin: other, progressRow } = await setUp("in_progress");
    expect((await approve(progressRow.id, other.cookie)).status).toBe(409);
    expect(spy).not.toHaveBeenCalled();
  });

  test("同時に 2 回承認しても、送るのは 1 回", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp();
    const otherAdmin = await loginAsAdmin();
    const responses = await Promise.all([
      approve(progressRow.id, admin.cookie),
      approve(progressRow.id, otherAdmin.cookie),
    ]);
    expect(responses.map((res) => res.status).sort()).toEqual([200, 409]);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("非承認と承認の取り消しでは送らない", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp();
    const approved = (await (await approve(progressRow.id, admin.cookie)).json()) as {
      entry: { id: string };
    };
    spy.mockClear();
    const otherAdmin = await loginAsAdmin();
    const reversed = await post(
      `/api/admin/point-entries/${approved.entry.id}/reverse`,
      otherAdmin.cookie,
    );
    expect(reversed.status).toBe(200);
    const rejected = await post(`/api/admin/progress/${progressRow.id}/reject`, otherAdmin.cookie);
    expect(rejected.status).toBe(200);
    expect(spy).not.toHaveBeenCalled();
  });

  test("通知は応答のあとの処理（waitUntil）に渡す", async () => {
    mockFetch();
    const { admin, progressRow } = await setUp();
    const { ctx, pending, settle } = fakeExecutionContext();
    const res = await app.request(
      `/api/admin/progress/${progressRow.id}/approve`,
      { method: "POST", headers: { Cookie: admin.cookie } },
      { ...env, DISCORD_MEMBER_WEBHOOK_URL: WEBHOOK },
      ctx,
    );
    expect(res.status).toBe(200);
    expect(pending).toHaveLength(1);
    await settle();
  });

  test("executionCtx がなくても例外にならず、承認は 200 になる", async () => {
    const spy = mockFetch();
    const { admin, progressRow } = await setUp();
    // 既存のテストと同じく、executionCtx を渡さずに呼ぶ
    const res = await app.request(
      `/api/admin/progress/${progressRow.id}/approve`,
      { method: "POST", headers: { Cookie: admin.cookie } },
      { ...env, DISCORD_MEMBER_WEBHOOK_URL: WEBHOOK },
    );
    expect(res.status).toBe(200);
    // 待たずに走らせた送信が、差し替えを戻す前に終わるのを待つ（戻したあとに本物の fetch が呼ばれないように）
    await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await spy.mock.results[0]?.value;
  });
});
