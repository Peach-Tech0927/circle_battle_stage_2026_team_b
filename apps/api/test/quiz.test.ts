import type {
  AdminParticipantsResponse,
  MemberTaskDetail,
  QuizAnswerResponse,
  Task,
} from "@app/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  notifications,
  pointEntries,
  progress,
  quizAttempts,
  quizzes,
  tasks,
  users,
} from "../src/db/schema";
import { app } from "../src/index";
import { readQuiz, recordQuizAnswer } from "../src/tasks/quiz";
import { type LoggedIn, login, loginAsAdmin, loginAsMember, send, sendJson } from "./helpers";

// クイズ（#75 の PR 3）。作成、問題の配り方（正解が漏れないこと）、採点と記録、全問正解での自動の付与、
// 版の確認、二重の回答、作った本人、無効な本人、取り消しと再挑戦、通知を確かめる

const db = drizzle(env.DB);

/** 2 問のクイズ。正解は [1, 0] */
const questions = [
  { prompt: "1 + 1 は？", choices: ["1", "2", "3"], answerIndex: 1 },
  { prompt: "桃の色は？", choices: ["ピンク", "青"], answerIndex: 0 },
];
const CORRECT = [1, 0];

const quizInput = {
  title: "ももポのクイズ",
  description: "全問正解で完了",
  rewardPoints: 15,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "growth",
  submissionMethod: "quiz",
  quiz: { questions },
};

/** 運営としてクイズのタスクを作る。作った運営も返す */
async function createQuiz(overrides: Record<string, unknown> = {}) {
  const admin = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...quizInput, ...overrides },
    admin.cookie,
  );
  expect(res.status).toBe(201);
  return { admin, task: (await res.json()) as Task };
}

const join = (taskId: string, cookie: string) =>
  sendJson("POST", `/api/tasks/${taskId}/participation`, {}, cookie);
const answer = (taskId: string, cookie: string | undefined, body: unknown) =>
  sendJson("POST", `/api/tasks/${taskId}/participation/quiz-answers`, body, cookie);
const detail = async (taskId: string, cookie: string) => {
  const res = await send("GET", `/api/tasks/${taskId}`, cookie);
  expect(res.status).toBe(200);
  const text = await res.text();
  return { text, body: JSON.parse(text) as MemberTaskDetail };
};
const reverse = (entryId: string, cookie: string) =>
  sendJson("POST", `/api/admin/point-entries/${entryId}/reverse`, {}, cookie);

/** クイズを作り、メンバーを 1 人参加させる */
async function joined() {
  const { admin, task } = await createQuiz();
  const member = await loginAsMember();
  expect((await join(task.id, member.cookie)).status).toBe(201);
  return { admin, task, member };
}

const grantsOf = (userId: string) =>
  db.select().from(pointEntries).where(eq(pointEntries.userId, userId));
const attemptsOf = async (taskId: string, userId: string) =>
  db
    .select({
      id: quizAttempts.id,
      passed: quizAttempts.passed,
      correct: quizAttempts.correctCount,
    })
    .from(quizAttempts)
    .innerJoin(progress, eq(progress.id, quizAttempts.progressId))
    .where(and(eq(progress.taskId, taskId), eq(progress.userId, userId)));
const notificationsOf = (userId: string) =>
  db.select().from(notifications).where(eq(notifications.recipientId, userId));

afterEach(() => {
  vi.restoreAllMocks();
});

describe("作成", () => {
  test("問題をタスクと同じ batch で保存する。応答に問題（正解）は含めない", async () => {
    const { task } = await createQuiz();
    expect(task.submissionMethod).toBe("quiz");
    expect(JSON.stringify(task)).not.toContain("answerIndex");
    const [row] = await db.select().from(quizzes).where(eq(quizzes.taskId, task.id));
    expect(row?.revision).toBe(1);
    expect(JSON.parse(row?.questions ?? "null")).toEqual(questions);
  });

  test("募集終了（closed）で作っても問題を保存する", async () => {
    const { task } = await createQuiz({ status: "closed" });
    expect(await db.select().from(quizzes).where(eq(quizzes.taskId, task.id))).toHaveLength(1);
  });

  test("クイズ以外の方式で問題を送ったら 400（quiz の項目）。タスクも作らない", async () => {
    const admin = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...quizInput, submissionMethod: "site", title: "作られないタスク" },
      admin.cookie,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["quiz"]]);
    expect(await db.select().from(tasks).where(eq(tasks.title, "作られないタスク"))).toEqual([]);
  });

  test("問題の誤りは、問題の位置の path で返る", async () => {
    const admin = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...quizInput, quiz: { questions: [{ ...questions[0], answerIndex: 9 }] } },
      admin.cookie,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([
      ["quiz", "questions", 0, "answerIndex"],
    ]);
  });
});

describe("問題の配り方", () => {
  test("参加前は配らない。参加中は問題文と選択肢だけを配り、正解は文字列としても含めない", async () => {
    const { task } = await createQuiz();
    const member = await loginAsMember();
    const before = await detail(task.id, member.cookie);
    expect(before.body.quiz).toBeNull();
    expect(before.body.ownQuiz).toBe(false);

    await join(task.id, member.cookie);
    const during = await detail(task.id, member.cookie);
    expect(during.body.quiz).toEqual({
      revision: 1,
      questions: questions.map(({ prompt, choices }) => ({ prompt, choices })),
    });
    expect(during.text).not.toContain("answerIndex");
  });

  test("ほかの人が参加中でも、参加していない人には配らない", async () => {
    const { task } = await joined();
    const other = await loginAsMember();
    const { body, text } = await detail(task.id, other.cookie);
    expect(body.quiz).toBeNull();
    expect(text).not.toContain("answerIndex");
  });

  test("完了したら配らない", async () => {
    const { task, member } = await joined();
    expect((await answer(task.id, member.cookie, { revision: 1, answers: CORRECT })).status).toBe(
      200,
    );
    const { body } = await detail(task.id, member.cookie);
    expect(body.myProgress?.status).toBe("completed");
    expect(body.quiz).toBeNull();
  });

  test("作った運営には ownQuiz が true。作成者そのものは返さない", async () => {
    const { admin, task } = await createQuiz();
    const { body, text } = await detail(task.id, admin.cookie);
    expect(body.ownQuiz).toBe(true);
    expect(text).not.toContain(admin.user.id);
  });

  test("クイズでないタスクは quiz が null、ownQuiz が false", async () => {
    const admin = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...quizInput, submissionMethod: "discord", quiz: undefined },
      admin.cookie,
    );
    const task = (await res.json()) as Task;
    const { body } = await detail(task.id, admin.cookie);
    expect(body.quiz).toBeNull();
    expect(body.ownQuiz).toBe(false);
  });
});

describe("回答と採点", () => {
  test("全問正解なら完了にし、作成者のない付与（created_by が NULL）と承認の通知を足す", async () => {
    const { task, member } = await joined();
    const res = await answer(task.id, member.cookie, { revision: 1, answers: CORRECT });
    expect(res.status).toBe(200);
    const body = (await res.json()) as QuizAnswerResponse;
    expect(body).toMatchObject({ passed: true, correctCount: 2, questionCount: 2 });
    expect(body.progress.status).toBe("completed");

    const grants = await grantsOf(member.user.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ points: 15, reason: "task", createdBy: null });
    const [notice] = await notificationsOf(member.user.id);
    expect(notice).toMatchObject({ kind: "approved", points: 15, createdBy: null });
    expect(await attemptsOf(task.id, member.user.id)).toMatchObject([{ passed: true, correct: 2 }]);
  });

  test("不合格なら正解の数だけを返し、参加中のまま。記録は残し、付与も通知もない", async () => {
    const { task, member } = await joined();
    const res = await answer(task.id, member.cookie, { revision: 1, answers: [1, 1] });
    expect(res.status).toBe(200);
    const body = (await res.json()) as QuizAnswerResponse;
    expect(body).toEqual({
      passed: false,
      correctCount: 1,
      questionCount: 2,
      progress: expect.objectContaining({ status: "in_progress" }),
    });
    expect(await grantsOf(member.user.id)).toEqual([]);
    expect(await notificationsOf(member.user.id)).toEqual([]);
    expect(await attemptsOf(task.id, member.user.id)).toMatchObject([
      { passed: false, correct: 1 },
    ]);

    // 再挑戦に制限はない
    expect((await answer(task.id, member.cookie, { revision: 1, answers: CORRECT })).status).toBe(
      200,
    );
    expect(await attemptsOf(task.id, member.user.id)).toHaveLength(2);
  });

  test.each([
    ["答えの数が少ない", [1], [["answers"]]],
    ["答えの数が多い", [1, 0, 0], [["answers"]]],
    ["選択肢の範囲外", [3, 0], [["answers", 0]]],
  ])("%s は 400 で、記録しない", async (_, answers, paths) => {
    const { task, member } = await joined();
    const res = await answer(task.id, member.cookie, { revision: 1, answers });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path)).toEqual(paths);
    expect(await attemptsOf(task.id, member.user.id)).toEqual([]);
  });

  test("本文の形が違えば 400、JSON でなければ 415、未ログインは 401", async () => {
    const { task, member } = await joined();
    expect((await answer(task.id, member.cookie, { answers: CORRECT })).status).toBe(400);
    const res = await app.request(
      `/api/tasks/${task.id}/participation/quiz-answers`,
      {
        method: "POST",
        headers: { Cookie: member.cookie, "Content-Type": "text/plain" },
        body: "x",
      },
      env,
    );
    expect(res.status).toBe(415);
    expect((await answer(task.id, undefined, { revision: 1, answers: CORRECT })).status).toBe(401);
  });

  test("ないタスクは 404、クイズでないタスクは 409 invalid_method", async () => {
    const member = await loginAsMember();
    const missing = await answer("no-such-task", member.cookie, { revision: 1, answers: [0] });
    expect(missing.status).toBe(404);

    const admin = await loginAsAdmin();
    const created = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...quizInput, submissionMethod: "discord", quiz: undefined },
      admin.cookie,
    );
    const task = (await created.json()) as Task;
    await join(task.id, member.cookie);
    const res = await answer(task.id, member.cookie, { revision: 1, answers: [0] });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_method" });
  });

  test("参加していなければ 409 not_participating", async () => {
    const { task } = await createQuiz();
    const member = await loginAsMember();
    const res = await answer(task.id, member.cookie, { revision: 1, answers: CORRECT });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "not_participating" });
  });

  test("クイズのタスクでの判定の依頼は 409 invalid_method", async () => {
    const { task, member } = await joined();
    const res = await sendJson(
      "POST",
      `/api/tasks/${task.id}/participation/submission`,
      {},
      member.cookie,
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_method" });
  });
});

describe("版の確認", () => {
  test("送った版がいまの版と違えば 409 quiz_changed（記録しない）", async () => {
    const { task, member } = await joined();
    const res = await answer(task.id, member.cookie, { revision: 2, answers: CORRECT });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "quiz_changed" });
    expect(await attemptsOf(task.id, member.user.id)).toEqual([]);
  });

  test("採点のために読んだあとに問題が編集されたら、記録も付与も入らず quiz_changed", async () => {
    const { task, member } = await joined();
    const read = await readQuiz(db, task.id);
    if (!read?.quiz) throw new Error("クイズを読めませんでした");
    // 読んだあとに、ほかの運営が問題を編集した（#75 の PR 4 の PUT と同じく版を進める）
    await db.update(quizzes).set({ revision: 2 }).where(eq(quizzes.taskId, task.id));

    const result = await recordQuizAnswer(db, {
      taskId: task.id,
      userId: member.user.id,
      quiz: read.quiz,
      answers: CORRECT,
      now: new Date().toISOString(),
    });
    expect(result).toEqual({ error: "quiz_changed" });
    expect(await attemptsOf(task.id, member.user.id)).toEqual([]);
    expect(await grantsOf(member.user.id)).toEqual([]);
    const [row] = await db.select().from(progress).where(eq(progress.userId, member.user.id));
    expect(row?.status).toBe("in_progress");
  });
});

describe("二重の回答", () => {
  test("同時に 2 回合格を送っても、付与は 1 行・通知は 1 件", async () => {
    const { task, member } = await joined();
    const [a, b] = await Promise.all([
      answer(task.id, member.cookie, { revision: 1, answers: CORRECT }),
      answer(task.id, member.cookie, { revision: 1, answers: CORRECT }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const failed = a.status === 409 ? a : b;
    expect(await failed.json()).toMatchObject({ error: "invalid_transition", status: "completed" });
    expect(await grantsOf(member.user.id)).toHaveLength(1);
    expect(await notificationsOf(member.user.id)).toHaveLength(1);
  });
});

describe("作った本人", () => {
  test("作った運営は挑戦できない（403 own_quiz）", async () => {
    const { admin, task } = await createQuiz();
    const res = await join(task.id, admin.cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "own_quiz" });
  });

  test("ほかの運営は挑戦できる", async () => {
    const { task } = await createQuiz();
    const other = await loginAsAdmin();
    expect((await join(task.id, other.cookie)).status).toBe(201);
  });

  test("作成者がいない（created_by が NULL）クイズは、誰でも挑戦できる", async () => {
    const { task } = await createQuiz();
    await db.update(tasks).set({ createdBy: null }).where(eq(tasks.id, task.id));
    const member = await loginAsMember();
    expect((await join(task.id, member.cookie)).status).toBe(201);
    const { body } = await detail(task.id, member.cookie);
    expect(body.ownQuiz).toBe(false);
  });

  test("作った本人でも、クイズでないタスクには参加できる", async () => {
    const admin = await loginAsAdmin();
    const created = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...quizInput, submissionMethod: "site", quiz: undefined },
      admin.cookie,
    );
    const task = (await created.json()) as Task;
    expect((await join(task.id, admin.cookie)).status).toBe(201);
  });
});

describe("無効な本人", () => {
  test("読んだあとに無効にされたら、記録も付与も入らず unauthorized", async () => {
    const { task, member } = await joined();
    const read = await readQuiz(db, task.id);
    if (!read?.quiz) throw new Error("クイズを読めませんでした");
    await db
      .update(users)
      .set({ disabledAt: new Date().toISOString() })
      .where(eq(users.id, member.user.id));
    const result = await recordQuizAnswer(db, {
      taskId: task.id,
      userId: member.user.id,
      quiz: read.quiz,
      answers: CORRECT,
      now: new Date().toISOString(),
    });
    expect(result).toEqual({ error: "unauthorized" });
    expect(await attemptsOf(task.id, member.user.id)).toEqual([]);
    expect(await grantsOf(member.user.id)).toEqual([]);
  });
});

describe("取り消しと再挑戦", () => {
  async function passed() {
    const ctx = await joined();
    await answer(ctx.task.id, ctx.member.cookie, { revision: 1, answers: CORRECT });
    const [grant] = await grantsOf(ctx.member.user.id);
    if (!grant) throw new Error("付与がありません");
    return { ...ctx, grant };
  }

  test("クイズの付与を取り消すと参加中に戻り、取り消しの通知が入る。もう一度合格すると付き直す", async () => {
    const { admin, task, member, grant } = await passed();
    const res = await reverse(grant.id, admin.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "in_progress" });
    const kinds = (await notificationsOf(member.user.id)).map((n) => n.kind).sort();
    expect(kinds).toEqual(["approved", "reversed"]);

    // 参加中に戻ったので、問題がまた配られる
    const { body } = await detail(task.id, member.cookie);
    expect(body.myProgress?.status).toBe("in_progress");
    expect(body.quiz?.revision).toBe(1);

    // 再挑戦して合格すると、新しい付与が付く（dedupe_key は同じ進捗の 2 回目）
    const again = await answer(task.id, member.cookie, { revision: 1, answers: CORRECT });
    expect(again.status).toBe(200);
    const entries = await grantsOf(member.user.id);
    expect(entries.map((e) => e.reason).sort()).toEqual(["reversal", "task", "task"]);
    expect(
      entries
        .filter((e) => e.reason === "task")
        .map((e) => e.dedupeKey)
        .sort(),
    ).toEqual([`grant:${grant.progressId}:1`, `grant:${grant.progressId}:2`]);
  });

  test("ふつうのタスクの取り消しは承認待ちに戻り、もう一度承認できる", async () => {
    const admin = await loginAsAdmin();
    const created = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...quizInput, submissionMethod: "discord", quiz: undefined },
      admin.cookie,
    );
    const task = (await created.json()) as Task;
    const member = await loginAsMember();
    const joinedProgress = (await (await join(task.id, member.cookie)).json()) as { id: string };
    await sendJson("POST", `/api/tasks/${task.id}/participation/submission`, {}, member.cookie);
    const approve = () =>
      sendJson("POST", `/api/admin/progress/${joinedProgress.id}/approve`, {}, admin.cookie);
    expect((await approve()).status).toBe(200);
    const [grant] = await grantsOf(member.user.id);
    if (!grant) throw new Error("付与がありません");

    const res = await reverse(grant.id, admin.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "submitted" });
    const kinds = (await notificationsOf(member.user.id)).map((n) => n.kind).sort();
    expect(kinds).toEqual(["approved", "reversed"]);
    expect((await approve()).status).toBe(200);
  });
});

describe("運営の参加者の画面", () => {
  test("クイズの回答の回数を返す", async () => {
    const { admin, task, member } = await joined();
    await answer(task.id, member.cookie, { revision: 1, answers: [0, 0] });
    await answer(task.id, member.cookie, { revision: 1, answers: [0, 1] });
    const res = await send("GET", `/api/admin/tasks/${task.id}/participants`, admin.cookie);
    const body = (await res.json()) as AdminParticipantsResponse;
    expect(body.task.submissionMethod).toBe("quiz");
    expect(body.participants.map((p) => p.quizAttemptCount)).toEqual([2]);
  });

  test("承認待ちの一覧にクイズは出ない", async () => {
    const { admin, task, member } = await joined();
    await answer(task.id, member.cookie, { revision: 1, answers: [0, 0] });
    const res = await send("GET", "/api/admin/submissions", admin.cookie);
    const body = (await res.json()) as { items: { task: { id: string } }[] };
    expect(body.items.map((item) => item.task.id)).not.toContain(task.id);
  });

  test("最近の承認に、クイズの付与は提出のしかた quiz を付けて出す", async () => {
    const { admin, task, member } = await joined();
    await answer(task.id, member.cookie, { revision: 1, answers: CORRECT });
    const res = await send("GET", "/api/admin/recent-grants", admin.cookie);
    const body = (await res.json()) as { items: { taskId: string; submissionMethod: string }[] };
    expect(body.items.find((item) => item.taskId === task.id)?.submissionMethod).toBe("quiz");
  });
});

describe("タスクの削除", () => {
  test("付与のないクイズのタスクは、回答の記録があっても消せて、問題と記録も消える", async () => {
    const { admin, task, member } = await joined();
    await answer(task.id, member.cookie, { revision: 1, answers: [0, 0] });
    const [attempt] = await attemptsOf(task.id, member.user.id);
    if (!attempt) throw new Error("回答の記録がありません");

    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie);
    expect(res.status).toBe(204);
    expect(await db.select().from(quizzes).where(eq(quizzes.taskId, task.id))).toEqual([]);
    expect(await db.select().from(quizAttempts).where(eq(quizAttempts.id, attempt.id))).toEqual([]);
  });
});

describe("Discord 通知", () => {
  const WEBHOOK = "https://discord.com/api/webhooks/0/test-token-not-real";

  /** Webhook の URL を足した env と、waitUntil を待てる executionCtx で回答を送る */
  async function answerWithWebhook(taskId: string, member: LoggedIn, answers: number[]) {
    const pending: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => void pending.push(promise),
      passThroughOnException: () => {},
      props: {},
    };
    const res = await app.request(
      `/api/tasks/${taskId}/participation/quiz-answers`,
      {
        method: "POST",
        headers: { Cookie: member.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ revision: 1, answers }),
      },
      { ...env, DISCORD_MEMBER_WEBHOOK_URL: WEBHOOK },
      ctx,
    );
    await Promise.all(pending);
    return res;
  }

  test("合格したときだけ、メンバー向けに承認と同じ通知を送る", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(null, { status: 204 }));
    const { task } = await createQuiz();
    const member = await login({ name: "桃太郎" });
    await join(task.id, member.cookie);

    expect((await answerWithWebhook(task.id, member, [0, 0])).status).toBe(200);
    expect(fetchSpy).not.toHaveBeenCalled();

    expect((await answerWithWebhook(task.id, member, CORRECT)).status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const content = String(JSON.parse(String(fetchSpy.mock.calls[0]?.[1]?.body)).content);
    expect(content).toContain("桃太郎");
    expect(content).toContain("ももポのクイズ");
  });
});
