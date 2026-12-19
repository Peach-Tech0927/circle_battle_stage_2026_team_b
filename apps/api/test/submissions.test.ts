import type {
  AdminSubmissionDetail,
  MemberTaskDetail,
  MyProgress,
  Submission,
  Task,
} from "@app/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { type LoggedIn, loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";
import { progress, submissions, users } from "../src/db/schema";
import { editSubmission } from "../src/tasks/participation";

// サイトで提出するタスク（#75 の PR 1）。提出のしかたの保存、判定の依頼と同時の提出物の保存、承認待ちのあいだの修正、
// 辞退・非承認・無効化での削除、取り下げ・承認の取り消しで残ること、承認の版の確認、運営向けの提出物の詳細を確かめる。

const growthInput = {
  title: "自己紹介を書く",
  description: "自己紹介を書いて提出する",
  rewardPoints: 20,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "growth",
};

/** 運営としてタスクを 1 件作る。既定はサイトで提出する成長タスク */
async function createTask(overrides: Record<string, unknown> = {}) {
  const { cookie } = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...growthInput, submissionMethod: "site", ...overrides },
    cookie,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as Task;
}

const join = (taskId: string, cookie: string) =>
  sendJson("POST", `/api/tasks/${taskId}/participation`, {}, cookie);
const submit = (taskId: string, cookie: string | undefined, body?: unknown) =>
  sendJson(
    "POST",
    `/api/tasks/${taskId}/participation/submission`,
    body === undefined ? {} : body,
    cookie,
  );
const edit = (taskId: string, cookie: string | undefined, body: unknown) =>
  sendJson("PUT", `/api/tasks/${taskId}/participation/submission`, body, cookie);
const unsubmit = (taskId: string, cookie: string) =>
  send("DELETE", `/api/tasks/${taskId}/participation/submission`, cookie);
const leave = (taskId: string, cookie: string) =>
  send("DELETE", `/api/tasks/${taskId}/participation`, cookie);
const approve = (progressId: string, cookie: string, body?: unknown) =>
  body === undefined
    ? request(`/api/admin/progress/${progressId}/approve`, {
        method: "POST",
        headers: { Cookie: cookie },
      })
    : sendJson("POST", `/api/admin/progress/${progressId}/approve`, body, cookie);
const reject = (progressId: string, cookie: string) =>
  sendJson("POST", `/api/admin/progress/${progressId}/reject`, {}, cookie);
const detailOf = (progressId: string, cookie: string) =>
  send("GET", `/api/admin/progress/${progressId}/submission`, cookie);

/** その進捗の提出物の行（なければ undefined） */
async function submissionRow(progressId: string) {
  const [row] = await drizzle(env.DB)
    .select()
    .from(submissions)
    .where(eq(submissions.progressId, progressId));
  return row;
}

async function progressRow(progressId: string) {
  const [row] = await drizzle(env.DB).select().from(progress).where(eq(progress.id, progressId));
  return row;
}

/** メンバーが参加して、本文つきで判定を依頼した状態を作る */
async function submitted(body = "# やったこと\n\n- 書いた") {
  const task = await createTask();
  const member = await loginAsMember();
  const joined = (await (await join(task.id, member.cookie)).json()) as MyProgress;
  const res = await submit(task.id, member.cookie, { body });
  expect(res.status).toBe(200);
  return { task, member, progressId: joined.id };
}

const missingId = "00000000-0000-4000-8000-000000000000";

describe("タスクの作成と応答の submissionMethod", () => {
  test("成長タスクはサイトで提出を選べ、作成・メンバーの一覧と詳細の応答に出る", async () => {
    const task = await createTask();
    expect(task.submissionMethod).toBe("site");
    const member = await loginAsMember();
    const detail = (await (
      await send("GET", `/api/tasks/${task.id}`, member.cookie)
    ).json()) as MemberTaskDetail;
    expect(detail.submissionMethod).toBe("site");
    expect(detail.submission).toBeNull();
    const list = (await (await send("GET", "/api/tasks", member.cookie)).json()) as {
      items: { id: string; submissionMethod: string }[];
    };
    expect(list.items.find((item) => item.id === task.id)?.submissionMethod).toBe("site");
  });

  test("省くと discord", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/tasks", growthInput, cookie);
    expect(res.status).toBe(201);
    expect(((await res.json()) as Task).submissionMethod).toBe("discord");
  });

  test.each([
    ["貢献タスクでサイトで提出", { type: "contribution", submissionMethod: "site" }],
    // クイズ（#75 の PR 3）は問題が要る。問題なしは quiz の項目のエラー
    ["問題のないクイズ", { submissionMethod: "quiz" }, "quiz"],
  ])("%s は 400", async (_, overrides, path = "submissionMethod") => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...growthInput, ...overrides },
      cookie,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path)).toEqual([[path]]);
  });

  test("編集では変えられない（知らない項目として 400）", async () => {
    const task = await createTask();
    const { cookie } = await loginAsAdmin();
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { submissionMethod: "discord" },
      cookie,
    );
    expect(res.status).toBe(400);
  });
});

describe("POST …/participation/submission（判定をお願いする）", () => {
  test("site: 本文つきで承認待ちになり、提出物を版 1 で保存する。本人の詳細に出る", async () => {
    const { task, member, progressId } = await submitted("内容");
    expect((await progressRow(progressId))?.status).toBe("submitted");
    const row = await submissionRow(progressId);
    expect(row).toMatchObject({ body: "内容", revision: 1 });
    expect(row?.createdAt).toBe(row?.updatedAt);

    const detail = (await (
      await send("GET", `/api/tasks/${task.id}`, member.cookie)
    ).json()) as MemberTaskDetail;
    expect(detail.submission).toEqual({
      body: "内容",
      images: [],
      revision: 1,
      createdAt: row?.createdAt,
      updatedAt: row?.updatedAt,
    });
  });

  test("site: 本文を整えて（前後の空白を取り、NFC で）保存する", async () => {
    const { progressId } = await submitted("  か\u3099  ");
    expect((await submissionRow(progressId))?.body).toBe("が");
  });

  test.each([
    ["本文なし", undefined],
    ["空白だけ", { body: "   " }],
    ["3001 文字", { body: "あ".repeat(3001) }],
  ])("site: %s は 400（path は body）で、状態も変えない", async (_, body) => {
    const task = await createTask();
    const member = await loginAsMember();
    const joined = (await (await join(task.id, member.cookie)).json()) as MyProgress;
    const res = await submit(task.id, member.cookie, body);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(json.error).toBe("invalid_input");
    expect(json.issues[0]?.path).toEqual(["body"]);
    expect((await progressRow(joined.id))?.status).toBe("in_progress");
    expect(await submissionRow(joined.id)).toBeUndefined();
  });

  test("site: ちょうど 3000 文字は通る", async () => {
    const { progressId } = await submitted("あ".repeat(3000));
    expect((await submissionRow(progressId))?.body).toHaveLength(3000);
  });

  test("discord: 本文なし（{}）は今までどおり通り、提出物の行は作らない", async () => {
    const task = await createTask({ submissionMethod: "discord" });
    const member = await loginAsMember();
    const joined = (await (await join(task.id, member.cookie)).json()) as MyProgress;
    const res = await request(`/api/tasks/${task.id}/participation/submission`, {
      method: "POST",
      headers: { Cookie: member.cookie },
    });
    expect(res.status).toBe(200);
    expect(await submissionRow(joined.id)).toBeUndefined();
  });

  test("discord: 本文を送ると 400（path は body）", async () => {
    const task = await createTask({ submissionMethod: "discord" });
    const member = await loginAsMember();
    await join(task.id, member.cookie);
    const res = await submit(task.id, member.cookie, { body: "内容" });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { issues: { path: string[] }[] };
    expect(json.issues[0]?.path).toEqual(["body"]);
  });

  test("知らない項目・JSON 以外の本文は断る", async () => {
    const task = await createTask();
    const member = await loginAsMember();
    await join(task.id, member.cookie);
    expect((await submit(task.id, member.cookie, { body: "内容", extra: 1 })).status).toBe(400);
    const plain = await request(`/api/tasks/${task.id}/participation/submission`, {
      method: "POST",
      headers: { Cookie: member.cookie, "Content-Type": "text/plain" },
      body: "内容",
    });
    expect(plain.status).toBe(415);
  });

  test("タスクがなければ 404、参加していなければ 409 で、提出物は作らない", async () => {
    const member = await loginAsMember();
    expect((await submit(missingId, member.cookie, { body: "内容" })).status).toBe(404);
    const task = await createTask();
    const res = await submit(task.id, member.cookie, { body: "参加していない人の内容" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("not_participating");
    const rows = await drizzle(env.DB).select().from(submissions);
    expect(rows.every((row) => row.body !== "参加していない人の内容")).toBe(true);
  });

  test("承認待ちのときにもう一度送ると 409 で、提出物は置き換えない", async () => {
    const { task, member, progressId } = await submitted("最初");
    const res = await submit(task.id, member.cookie, { body: "二度目" });
    expect(res.status).toBe(409);
    expect(await submissionRow(progressId)).toMatchObject({ body: "最初", revision: 1 });
  });

  test("取り下げても提出物は残り、詳細に出る。出し直すと置き換えて版が進み、最初に出した日時は変えない", async () => {
    const { task, member, progressId } = await submitted("最初");
    const first = await submissionRow(progressId);
    expect((await unsubmit(task.id, member.cookie)).status).toBe(200);
    expect(await submissionRow(progressId)).toEqual(first);
    const detail = (await (
      await send("GET", `/api/tasks/${task.id}`, member.cookie)
    ).json()) as MemberTaskDetail;
    expect(detail.myProgress?.status).toBe("in_progress");
    expect(detail.submission?.body).toBe("最初");

    expect((await submit(task.id, member.cookie, { body: "出し直し" })).status).toBe(200);
    const again = await submissionRow(progressId);
    expect(again).toMatchObject({ body: "出し直し", revision: 2, createdAt: first?.createdAt });
  });

  test("メンバーの詳細は、ほかの人の提出物を返さない", async () => {
    const { task } = await submitted("ほかの人の内容");
    const other = await loginAsMember();
    const detail = (await (
      await send("GET", `/api/tasks/${task.id}`, other.cookie)
    ).json()) as MemberTaskDetail;
    expect(detail.submission).toBeNull();
    await join(task.id, other.cookie);
    const joined = (await (
      await send("GET", `/api/tasks/${task.id}`, other.cookie)
    ).json()) as MemberTaskDetail;
    expect(joined.submission).toBeNull();
  });
});

describe("PUT …/participation/submission（内容を直す）", () => {
  test("承認待ちなら直せて版が 1 進み、判定を依頼した日時（progress.updated_at）は変えない", async () => {
    const { task, member, progressId } = await submitted("最初");
    const before = await progressRow(progressId);
    const res = await edit(task.id, member.cookie, { body: "直した" });
    expect(res.status).toBe(200);
    const json = (await res.json()) as Submission;
    expect(json).toMatchObject({ body: "直した", revision: 2 });
    expect(await submissionRow(progressId)).toMatchObject({ body: "直した", revision: 2 });
    expect((await progressRow(progressId))?.updatedAt).toBe(before?.updatedAt);
  });

  test("参加中（取り下げたあと）は 409 invalid_transition", async () => {
    const { task, member, progressId } = await submitted("最初");
    await unsubmit(task.id, member.cookie);
    const res = await edit(task.id, member.cookie, { body: "直した" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "invalid_transition", status: "in_progress" });
    expect((await submissionRow(progressId))?.body).toBe("最初");
  });

  test("Discord で提出するタスクの承認待ち（提出物の行がない）は 409 invalid_transition", async () => {
    const task = await createTask({ submissionMethod: "discord" });
    const member = await loginAsMember();
    await join(task.id, member.cookie);
    await submit(task.id, member.cookie);
    const res = await edit(task.id, member.cookie, { body: "直した" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "invalid_transition", status: "submitted" });
  });

  test("ほかの人のタスク（参加していない）は 409 not_participating、ないタスクは 404、未ログインは 401", async () => {
    const { task, progressId } = await submitted("本人の内容");
    const other = await loginAsMember();
    const res = await edit(task.id, other.cookie, { body: "書き換え" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("not_participating");
    expect((await submissionRow(progressId))?.body).toBe("本人の内容");
    expect((await edit(missingId, other.cookie, { body: "内容" })).status).toBe(404);
    expect((await edit(task.id, undefined, { body: "内容" })).status).toBe(401);
  });

  test("完了したあとは 409 invalid_transition", async () => {
    const { task, member, progressId } = await submitted("最初");
    const admin = await loginAsAdmin();
    expect((await approve(progressId, admin.cookie, { submissionRevision: 1 })).status).toBe(200);
    const res = await edit(task.id, member.cookie, { body: "直した" });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "invalid_transition", status: "completed" });
  });

  test("本文の誤りは 400、JSON 以外は 415", async () => {
    const { task, member } = await submitted();
    expect((await edit(task.id, member.cookie, { body: "" })).status).toBe(400);
    expect((await edit(task.id, member.cookie, {})).status).toBe(400);
    const plain = await request(`/api/tasks/${task.id}/participation/submission`, {
      method: "PUT",
      headers: { Cookie: member.cookie, "Content-Type": "text/plain" },
      body: "内容",
    });
    expect(plain.status).toBe(415);
  });

  test("リクエストの途中で無効にされた本人は unauthorized で、内容は変えない", async () => {
    const { task, member, progressId } = await submitted("最初");
    await drizzle(env.DB)
      .update(users)
      .set({ disabledAt: new Date().toISOString() })
      .where(eq(users.id, member.user.id));
    const result = await editSubmission(
      env.DB,
      task.id,
      member.user.id,
      "直した",
      new Date().toISOString(),
    );
    expect(result).toEqual({ error: "unauthorized" });
    expect((await submissionRow(progressId))?.body).toBe("最初");
  });
});

describe("承認と提出物の版", () => {
  test("見ていた版と同じなら承認でき、提出物は残る", async () => {
    const { progressId } = await submitted("内容");
    const admin = await loginAsAdmin();
    const res = await approve(progressId, admin.cookie, { submissionRevision: 1 });
    expect(res.status).toBe(200);
    expect((await progressRow(progressId))?.status).toBe("completed");
    expect((await submissionRow(progressId))?.body).toBe("内容");
  });

  test.each([
    ["版が違う", { submissionRevision: 2 }],
    ["版を送らない（本文なし）", undefined],
    ["版を送らない（{}）", {}],
  ])("site のタスクで %s と 409 submission_changed で、承認しない", async (_, body) => {
    const { progressId } = await submitted("内容");
    const admin = await loginAsAdmin();
    const res = await approve(progressId, admin.cookie, body);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("submission_changed");
    expect((await progressRow(progressId))?.status).toBe("submitted");
  });

  test("discord のタスクは版を送らなくても承認できる", async () => {
    const task = await createTask({ submissionMethod: "discord" });
    const member = await loginAsMember();
    const joined = (await (await join(task.id, member.cookie)).json()) as MyProgress;
    await submit(task.id, member.cookie);
    const admin = await loginAsAdmin();
    expect((await approve(joined.id, admin.cookie)).status).toBe(200);
  });

  test("版の形の誤りは 400", async () => {
    const { progressId } = await submitted();
    const admin = await loginAsAdmin();
    for (const body of [{ submissionRevision: 0 }, { submissionRevision: 1.5 }, { extra: 1 }]) {
      expect((await approve(progressId, admin.cookie, body)).status).toBe(400);
    }
  });

  test("運営が見たあとに本人が直すと、見ていた版での承認は 409 submission_changed。読み直した版なら通る", async () => {
    const { task, member, progressId } = await submitted("最初");
    const admin = await loginAsAdmin();
    const seen = (await (await detailOf(progressId, admin.cookie)).json()) as AdminSubmissionDetail;
    expect(seen.submission?.revision).toBe(1);
    expect((await edit(task.id, member.cookie, { body: "直した" })).status).toBe(200);
    const stale = await approve(progressId, admin.cookie, { submissionRevision: 1 });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: string }).error).toBe("submission_changed");
    expect((await approve(progressId, admin.cookie, { submissionRevision: 2 })).status).toBe(200);
  });

  test("承認が先なら、そのあとの修正は 409 invalid_transition", async () => {
    const { task, member, progressId } = await submitted("最初");
    const admin = await loginAsAdmin();
    expect((await approve(progressId, admin.cookie, { submissionRevision: 1 })).status).toBe(200);
    expect((await edit(task.id, member.cookie, { body: "直した" })).status).toBe(409);
    expect((await submissionRow(progressId))?.body).toBe("最初");
  });

  test("承認を取り消しても提出物は残り、承認待ちに戻る", async () => {
    const { progressId } = await submitted("内容");
    const admin = await loginAsAdmin();
    const approved = (await (
      await approve(progressId, admin.cookie, { submissionRevision: 1 })
    ).json()) as { entry: { id: string } };
    const res = await sendJson(
      "POST",
      `/api/admin/point-entries/${approved.entry.id}/reverse`,
      {},
      admin.cookie,
    );
    expect(res.status).toBe(200);
    expect((await progressRow(progressId))?.status).toBe("submitted");
    expect(await submissionRow(progressId)).toMatchObject({ body: "内容", revision: 1 });
  });
});

describe("外すときの提出物の削除", () => {
  test("辞退で消える。取り下げたあとの辞退でも消える", async () => {
    const a = await submitted();
    expect((await leave(a.task.id, a.member.cookie)).status).toBe(200);
    expect(await submissionRow(a.progressId)).toBeUndefined();

    const b = await submitted();
    await unsubmit(b.task.id, b.member.cookie);
    expect((await leave(b.task.id, b.member.cookie)).status).toBe(200);
    expect(await submissionRow(b.progressId)).toBeUndefined();
  });

  test("完了したあとの辞退は 409 で、提出物は消えない", async () => {
    const { task, member, progressId } = await submitted();
    const admin = await loginAsAdmin();
    await approve(progressId, admin.cookie, { submissionRevision: 1 });
    expect((await leave(task.id, member.cookie)).status).toBe(409);
    expect(await submissionRow(progressId)).toBeDefined();
  });

  test("非承認で消える", async () => {
    const { progressId } = await submitted();
    const admin = await loginAsAdmin();
    expect((await reject(progressId, admin.cookie)).status).toBe(200);
    expect(await submissionRow(progressId)).toBeUndefined();
  });

  test("非承認できなかったとき（完了している・自分の分）は消えない", async () => {
    const done = await submitted();
    const admin = await loginAsAdmin();
    await approve(done.progressId, admin.cookie, { submissionRevision: 1 });
    expect((await reject(done.progressId, admin.cookie)).status).toBe(409);
    expect(await submissionRow(done.progressId)).toBeDefined();

    // 運営が自分で参加して提出した分は、自分では非承認にできない
    const task = await createTask();
    const self = await loginAsAdmin();
    const joined = (await (await join(task.id, self.cookie)).json()) as MyProgress;
    await submit(task.id, self.cookie, { body: "運営の内容" });
    expect((await reject(joined.id, self.cookie)).status).toBe(403);
    expect(await submissionRow(joined.id)).toBeDefined();
  });

  test("無効化で、参加中・承認待ちの提出物は消え、完了の提出物は残る", async () => {
    const member = await loginAsMember();
    const admin = await loginAsAdmin();
    const ids: Record<string, string> = {};
    for (const name of ["submitted", "withdrawn", "completed"] as const) {
      const task = await createTask();
      const joined = (await (await join(task.id, member.cookie)).json()) as MyProgress;
      await submit(task.id, member.cookie, { body: name });
      if (name === "withdrawn") await unsubmit(task.id, member.cookie);
      if (name === "completed") await approve(joined.id, admin.cookie, { submissionRevision: 1 });
      ids[name] = joined.id;
    }
    const res = await sendJson(
      "POST",
      `/api/admin/members/${member.user.id}/disable`,
      {},
      admin.cookie,
    );
    expect(res.status).toBe(200);
    expect(await submissionRow(ids.submitted!)).toBeUndefined();
    expect(await submissionRow(ids.withdrawn!)).toBeUndefined();
    expect((await submissionRow(ids.completed!))?.body).toBe("completed");
  });

  test("無効化できなかったとき（自分自身）は消えない", async () => {
    const task = await createTask();
    const admin = await loginAsAdmin();
    const joined = (await (await join(task.id, admin.cookie)).json()) as MyProgress;
    await submit(task.id, admin.cookie, { body: "運営の内容" });
    const res = await sendJson(
      "POST",
      `/api/admin/members/${admin.user.id}/disable`,
      {},
      admin.cookie,
    );
    expect(res.status).toBe(400);
    expect(await submissionRow(joined.id)).toBeDefined();
  });

  test("タスクの削除で、進捗と一緒に消える", async () => {
    const { task, progressId } = await submitted();
    const admin = await loginAsAdmin();
    expect((await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie)).status).toBe(204);
    expect(await submissionRow(progressId)).toBeUndefined();
  });
});

describe("GET /api/admin/progress/:progressId/submission（提出物の詳細）", () => {
  test("承認待ちなら、提出した人・タスク・提出物を返す", async () => {
    const { task, member, progressId } = await submitted("内容");
    const admin = await loginAsAdmin();
    const res = await detailOf(progressId, admin.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminSubmissionDetail;
    const row = await submissionRow(progressId);
    const prog = await progressRow(progressId);
    expect(body).toEqual({
      progressId,
      status: "submitted",
      joinedAt: prog?.createdAt,
      submittedAt: prog?.updatedAt,
      user: {
        id: member.user.id,
        githubUsername: member.user.githubUsername,
        name: null,
        avatarUrl: null,
      },
      task: {
        id: task.id,
        title: task.title,
        type: "growth",
        rewardPoints: 20,
        submissionMethod: "site",
      },
      submission: {
        body: "内容",
        images: [],
        revision: 1,
        createdAt: row?.createdAt,
        updatedAt: row?.updatedAt,
      },
      grant: null,
    });
  });

  test("完了なら、提出物と有効な付与を返す", async () => {
    const { progressId } = await submitted("内容");
    const admin = await loginAsAdmin();
    const approved = (await (
      await approve(progressId, admin.cookie, { submissionRevision: 1 })
    ).json()) as { entry: { id: string; points: number; createdAt: string } };
    const body = (await (await detailOf(progressId, admin.cookie)).json()) as AdminSubmissionDetail;
    expect(body.status).toBe("completed");
    expect(body.submission?.body).toBe("内容");
    expect(body.grant).toEqual({
      entryId: approved.entry.id,
      points: approved.entry.points,
      createdAt: approved.entry.createdAt,
    });
  });

  test("取り下げて参加中に戻っているときは、提出物を null にする", async () => {
    const { task, member, progressId } = await submitted("取り下げた内容");
    await unsubmit(task.id, member.cookie);
    const admin = await loginAsAdmin();
    const body = (await (await detailOf(progressId, admin.cookie)).json()) as AdminSubmissionDetail;
    expect(body.status).toBe("in_progress");
    expect(body.submission).toBeNull();
  });

  test("外れた進捗は released で、提出物は null", async () => {
    const { progressId } = await submitted();
    const admin = await loginAsAdmin();
    await reject(progressId, admin.cookie);
    const body = (await (await detailOf(progressId, admin.cookie)).json()) as AdminSubmissionDetail;
    expect(body.status).toBe("released");
    expect(body.submission).toBeNull();
  });

  test("自分の進捗の提出物も読める", async () => {
    const task = await createTask();
    const admin: LoggedIn = await loginAsAdmin();
    const joined = (await (await join(task.id, admin.cookie)).json()) as MyProgress;
    await submit(task.id, admin.cookie, { body: "運営の内容" });
    const body = (await (await detailOf(joined.id, admin.cookie)).json()) as AdminSubmissionDetail;
    expect(body.submission?.body).toBe("運営の内容");
  });

  test("メンバーは 403、未ログインは 401、ない進捗は 404", async () => {
    const { progressId, member } = await submitted();
    expect((await detailOf(progressId, member.cookie)).status).toBe(403);
    expect((await send("GET", `/api/admin/progress/${progressId}/submission`)).status).toBe(401);
    const admin = await loginAsAdmin();
    expect((await detailOf(missingId, admin.cookie)).status).toBe(404);
  });
});

describe("運営の一覧に出す方式と提出物の有無", () => {
  test("承認待ちの一覧の task に方式、参加者の一覧に hasSubmission が出る", async () => {
    const { task, progressId } = await submitted();
    const other = await loginAsMember();
    await join(task.id, other.cookie);
    const admin = await loginAsAdmin();
    const list = (await (await send("GET", "/api/admin/submissions", admin.cookie)).json()) as {
      items: { progressId: string; task: { submissionMethod: string } }[];
    };
    expect(list.items.find((item) => item.progressId === progressId)?.task.submissionMethod).toBe(
      "site",
    );
    const participants = (await (
      await send("GET", `/api/admin/tasks/${task.id}/participants`, admin.cookie)
    ).json()) as {
      task: { submissionMethod: string };
      participants: { progressId: string; hasSubmission: boolean }[];
    };
    expect(participants.task.submissionMethod).toBe("site");
    expect(
      participants.participants.map((p) => [p.progressId === progressId, p.hasSubmission]),
    ).toEqual([
      [true, true],
      [false, false],
    ]);
  });
});
