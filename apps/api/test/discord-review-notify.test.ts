import { env } from "cloudflare:workers";
import { afterEach, describe, expect, test, vi } from "vitest";
import { app } from "../src/index";
import { claimReviewNotification, REVIEW_NOTIFY_INTERVAL_MS } from "../src/tasks/review-notify";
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

  test("取り下げでは送らない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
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

describe("判定の依頼の通知の間引き（同じ人・同じタスクで 10 分に 1 回まで）", () => {
  const MINUTE = 60 * 1000;

  /** その人・そのタスクの progress 行の、通知の権利を取った日時を、いまから minutesAgo 分前にずらす */
  async function shiftNotifiedAt(taskId: string, userId: string, minutesAgo: number) {
    await env.DB.prepare(
      "UPDATE progress SET submit_notified_at = ?1 WHERE task_id = ?2 AND user_id = ?3 AND submit_notified_at IS NOT NULL",
    )
      .bind(new Date(Date.now() - minutesAgo * MINUTE).toISOString(), taskId, userId)
      .run();
  }

  /** 参加・辞退（判定の依頼と取り下げは post で送る） */
  async function participation(method: "POST" | "DELETE", taskId: string, cookie: string) {
    return app.request(
      `/api/tasks/${taskId}/participation`,
      { method, headers: { Cookie: cookie } },
      env,
    );
  }

  test("1 回目は送り、10 分以内に取り下げて依頼し直しても送らない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    // 通知は間引いても、判定の依頼そのものは成功する
    const again = await post("submit", task.id, member.cookie);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ status: "submitted" });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("前の通知から 10 分経っていれば、もう一度送る", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    // 9 分前ならまだ送らない
    await shiftNotifiedAt(task.id, member.user.id, 9);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);

    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    await shiftNotifiedAt(task.id, member.user.id, 10);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test("辞退して参加し直し（別の行になっても）、10 分以内に依頼したら送らない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await participation("DELETE", task.id, member.cookie)).status).toBe(200);
    expect((await participation("POST", task.id, member.cookie)).status).toBe(201);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);

    const { results } = await env.DB.prepare(
      "SELECT status FROM progress WHERE task_id = ?1 AND user_id = ?2 ORDER BY created_at",
    )
      .bind(task.id, member.user.id)
      .all<{ status: string }>();
    expect(results.map((r) => r.status).sort()).toEqual(["released", "submitted"]);
  });

  test("別のタスク・別の人なら、10 分以内でも送る", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    const otherTask = await insertTask("ゴミ出し");
    await insertProgress(otherTask.id, member.user.id, "in_progress");
    const other = await login({ name: "金太郎" });
    await insertProgress(task.id, other.user.id, "in_progress");

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await post("submit", otherTask.id, member.cookie)).status).toBe(200);
    expect((await post("submit", task.id, other.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  test("送信に失敗しても、権利を取った時刻は残し、10 分以内は送り直さない", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(null, { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { member, task } = await setUp();

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  test("権利を取っても updated_at（判定を依頼した日時）は変えない", async () => {
    mockFetch();
    const { member, task } = await setUp();

    const res = await post("submit", task.id, member.cookie);
    const body = (await res.json()) as { id: string; updatedAt: string };
    const row = await env.DB.prepare(
      "SELECT updated_at, submit_notified_at FROM progress WHERE id = ?1",
    )
      .bind(body.id)
      .first<{ updated_at: string; submit_notified_at: string | null }>();
    expect(row?.updated_at).toBe(body.updatedAt);
    expect(row?.submit_notified_at).not.toBeNull();
  });

  test("URL が未設定のときは、権利も取らない（あとで設定しても、すぐに送れる）", async () => {
    mockFetch();
    const { member, task } = await setUp();
    const res = await post("submit", task.id, member.cookie, null);
    const body = (await res.json()) as { id: string };
    const row = await env.DB.prepare("SELECT submit_notified_at FROM progress WHERE id = ?1")
      .bind(body.id)
      .first<{ submit_notified_at: string | null }>();
    expect(row?.submit_notified_at).toBeNull();
  });

  test("同時に権利を取りに来ても、取れるのは 1 つだけ", async () => {
    const { member, task } = await setUp();
    const row = await env.DB.prepare("SELECT id FROM progress WHERE task_id = ?1 AND user_id = ?2")
      .bind(task.id, member.user.id)
      .first<{ id: string }>();
    if (!row) throw new Error("進捗がありません");
    const target = { progressId: row.id, taskId: task.id, userId: member.user.id };
    const now = new Date();
    // 判定待ちでない行では取れない（応答のあと、運営が先に非承認にしていた場合に、外れた行へ記録を入れ直さないため）
    expect(await claimReviewNotification(env.DB, target, now)).toBe(false);
    await env.DB.prepare("UPDATE progress SET status = 'submitted' WHERE id = ?1")
      .bind(row.id)
      .run();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => claimReviewNotification(env.DB, target, now)),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  test("間隔は 10 分", () => {
    expect(REVIEW_NOTIFY_INTERVAL_MS).toBe(10 * MINUTE);
  });
});

describe("運営が差し戻した・非承認にした・承認を取り消した直後の出し直しは、10 分以内でも送る", () => {
  /** 運営の操作。承認の通知（メンバー向け）は URL を入れないので送らない */
  async function adminPost(path: string, cookie: string) {
    const res = await app.request(path, { method: "POST", headers: { Cookie: cookie } }, env);
    expect(res.status).toBe(200);
    return res.json() as Promise<{ entry?: { id: string } }>;
  }

  async function participation(method: "POST" | "DELETE", taskId: string, cookie: string) {
    return app.request(
      `/api/tasks/${taskId}/participation`,
      { method, headers: { Cookie: cookie } },
      env,
    );
  }

  async function progressId(taskId: string, userId: string) {
    const row = await env.DB.prepare(
      "SELECT id FROM progress WHERE task_id = ?1 AND user_id = ?2 AND status != 'released'",
    )
      .bind(taskId, userId)
      .first<{ id: string }>();
    if (!row) throw new Error("進捗がありません");
    return row.id;
  }

  test("非承認の直後に参加し直して依頼すると送る", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    const admin = await login({ isAdmin: true });

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    const rejectedId = await progressId(task.id, member.user.id);
    const before = await env.DB.prepare("SELECT updated_at FROM progress WHERE id = ?1")
      .bind(rejectedId)
      .first<{ updated_at: string }>();
    await adminPost(`/api/admin/progress/${rejectedId}/reject`, admin.cookie);
    expect((await participation("POST", task.id, member.cookie)).status).toBe(201);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);

    // 間引きの解除は submit_notified_at だけを変える。外した行は released のままで、参加し直した行の updated_at は依頼の日時のまま
    const resubmittedAt = await env.DB.prepare(
      "SELECT updated_at FROM progress WHERE task_id = ?1 AND user_id = ?2 AND status = 'submitted'",
    )
      .bind(task.id, member.user.id)
      .first<{ updated_at: string }>();
    const rows = await env.DB.prepare(
      "SELECT id, status, updated_at FROM progress WHERE task_id = ?1 AND user_id = ?2",
    )
      .bind(task.id, member.user.id)
      .all<{ id: string; status: string; updated_at: string }>();
    expect(rows.results.find((r) => r.id === rejectedId)?.status).toBe("released");
    expect(rows.results.find((r) => r.id !== rejectedId)?.updated_at).toBe(
      resubmittedAt?.updated_at,
    );
    expect(before?.updated_at).toBeTruthy();
  });

  test("差し戻しの直後に依頼し直すと送る（#78）", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    const admin = await login({ isAdmin: true });

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    const res = await app.request(
      `/api/admin/progress/${await progressId(task.id, member.user.id)}/return`,
      {
        method: "POST",
        headers: { Cookie: admin.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ reason: "写真を足してください" }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test("承認の取り消しの直後に取り下げて依頼し直すと送る", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    const admin = await login({ isAdmin: true });

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    const id = await progressId(task.id, member.user.id);
    const approved = await adminPost(`/api/admin/progress/${id}/approve`, admin.cookie);
    await adminPost(`/api/admin/point-entries/${approved.entry?.id}/reverse`, admin.cookie);
    // 取り消しで承認待ちに戻るので、取り下げてから依頼し直す
    expect((await post("withdraw", task.id, member.cookie)).status).toBe(200);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test("別の人・別のタスクの記録は解かない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    const otherTask = await insertTask("ゴミ出し");
    await insertProgress(otherTask.id, member.user.id, "in_progress");
    const admin = await login({ isAdmin: true });

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await post("submit", otherTask.id, member.cookie)).status).toBe(200);
    await adminPost(
      `/api/admin/progress/${await progressId(task.id, member.user.id)}/reject`,
      admin.cookie,
    );
    // 非承認にしていないほうのタスクは、10 分以内の出し直しで送らない
    expect((await post("withdraw", otherTask.id, member.cookie)).status).toBe(200);
    expect((await post("submit", otherTask.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  test("非承認にできなかったとき（409）は解かない", async () => {
    const spy = mockFetch();
    const { member, task } = await setUp();
    const admin = await login({ isAdmin: true });

    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect((await participation("DELETE", task.id, member.cookie)).status).toBe(200);
    const released = await env.DB.prepare(
      "SELECT id FROM progress WHERE task_id = ?1 AND user_id = ?2",
    )
      .bind(task.id, member.user.id)
      .first<{ id: string }>();
    const res = await app.request(
      `/api/admin/progress/${released?.id}/reject`,
      { method: "POST", headers: { Cookie: admin.cookie } },
      env,
    );
    expect(res.status).toBe(409);
    expect((await participation("POST", task.id, member.cookie)).status).toBe(201);
    expect((await post("submit", task.id, member.cookie)).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

test("同じ人・同じタスクの別の行で同時に権利を取りに来ても、取れるのは 1 つだけ", async () => {
  const member = await login();
  const task = await insertTask("別の行");
  const released = await insertProgress(task.id, member.user.id, "released");
  const current = await insertProgress(task.id, member.user.id, "submitted");
  const now = new Date();
  const results = await Promise.all(
    [released, current, released, current].map((row) =>
      claimReviewNotification(
        env.DB,
        { progressId: row.id, taskId: task.id, userId: member.user.id },
        now,
      ),
    ),
  );
  expect(results.filter(Boolean)).toHaveLength(1);
});
