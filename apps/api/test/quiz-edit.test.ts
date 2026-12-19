import type { AdminQuiz, MemberTaskDetail, Task } from "@app/shared";
import { env } from "cloudflare:workers";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { pointEntries, progress, quizAttempts, quizzes } from "../src/db/schema";
import { readQuiz, recordQuizAnswer } from "../src/tasks/quiz";
import { loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";

// クイズの問題の編集（#75 の PR 4）。権限、クイズでないタスク、入力の境界、版の一致・不一致、
// 編集と回答が競ったときに古い問題での採点が書き込まれないこと、合格した人の記録に触らないこと、
// メンバー向けの応答に正解が漏れないことを確かめる

const db = drizzle(env.DB);

/** どこにもない ID */
const missingId = "00000000-0000-4000-8000-000000000000";

/** 2 問のクイズ。正解は [1, 0] */
const questions = [
  { prompt: "1 + 1 は？", choices: ["1", "2", "3"], answerIndex: 1 },
  { prompt: "桃の色は？", choices: ["ピンク", "青"], answerIndex: 0 },
];
const CORRECT = [1, 0];

/** 編集後の問題。1 問目の正解を変え、2 問を入れ替え、3 問目を足す。正解は [0, 2, 1] */
const edited = [
  { prompt: "桃の色は？", choices: ["ピンク", "青"], answerIndex: 0 },
  { prompt: "1 + 1 は？", choices: ["1", "3", "2"], answerIndex: 2 },
  { prompt: "空の色は？", choices: ["赤", "青"], answerIndex: 1 },
];
const EDITED_CORRECT = [0, 2, 1];

const taskInput = {
  title: "ももポのクイズ",
  description: "全問正解で完了",
  rewardPoints: 15,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "growth",
};

async function createTask(admin: { cookie: string }, overrides: Record<string, unknown>) {
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...taskInput, ...overrides },
    admin.cookie,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as Task;
}

/** 運営としてクイズのタスクを作る */
async function createQuiz() {
  const admin = await loginAsAdmin();
  const task = await createTask(admin, { submissionMethod: "quiz", quiz: { questions } });
  return { admin, task };
}

const quizPath = (taskId: string) => `/api/admin/tasks/${taskId}/quiz`;
const getQuiz = (taskId: string, cookie?: string) => send("GET", quizPath(taskId), cookie);
const putQuiz = (taskId: string, body: unknown, cookie?: string) =>
  sendJson("PUT", quizPath(taskId), body, cookie);
const join = (taskId: string, cookie: string) =>
  sendJson("POST", `/api/tasks/${taskId}/participation`, {}, cookie);
const answer = (taskId: string, cookie: string, body: unknown) =>
  sendJson("POST", `/api/tasks/${taskId}/participation/quiz-answers`, body, cookie);
const detail = async (taskId: string, cookie: string) => {
  const res = await send("GET", `/api/tasks/${taskId}`, cookie);
  expect(res.status).toBe(200);
  const text = await res.text();
  return { text, body: JSON.parse(text) as MemberTaskDetail };
};

const progressOf = (taskId: string, userId: string) =>
  db
    .select()
    .from(progress)
    .where(and(eq(progress.taskId, taskId), eq(progress.userId, userId)));
const grantsOf = (userId: string) =>
  db.select().from(pointEntries).where(eq(pointEntries.userId, userId));
const attemptsOf = (taskId: string, userId: string) =>
  db
    .select({
      id: quizAttempts.id,
      quizRevision: quizAttempts.quizRevision,
      passed: quizAttempts.passed,
      correctCount: quizAttempts.correctCount,
      questionCount: quizAttempts.questionCount,
      createdAt: quizAttempts.createdAt,
    })
    .from(quizAttempts)
    .innerJoin(progress, eq(progress.id, quizAttempts.progressId))
    .where(and(eq(progress.taskId, taskId), eq(progress.userId, userId)));
const quizRow = async (taskId: string) =>
  (await db.select().from(quizzes).where(eq(quizzes.taskId, taskId)))[0];

describe("権限", () => {
  test("未ログインは 401、メンバーは 403（読み取りも編集も）。問題は変わらない", async () => {
    const { task } = await createQuiz();
    const member = await loginAsMember();
    expect((await getQuiz(task.id)).status).toBe(401);
    expect((await getQuiz(task.id, member.cookie)).status).toBe(403);
    expect((await putQuiz(task.id, { revision: 1, questions: edited })).status).toBe(401);
    const res = await putQuiz(task.id, { revision: 1, questions: edited }, member.cookie);
    expect(res.status).toBe(403);
    expect((await quizRow(task.id))?.revision).toBe(1);
  });
});

describe("GET /api/admin/tasks/:taskId/quiz", () => {
  test("運営には正解つきで版と更新日時を返す", async () => {
    const { admin, task } = await createQuiz();
    const res = await getQuiz(task.id, admin.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminQuiz;
    expect(body).toEqual({
      revision: 1,
      questions,
      updatedAt: (await quizRow(task.id))?.updatedAt,
    });
  });

  test("作っていない運営も読める", async () => {
    const { task } = await createQuiz();
    const other = await loginAsAdmin();
    expect((await getQuiz(task.id, other.cookie)).status).toBe(200);
  });

  test("ないタスク・クイズでないタスクは 404", async () => {
    const admin = await loginAsAdmin();
    const discord = await createTask(admin, { submissionMethod: "discord" });
    const site = await createTask(admin, { submissionMethod: "site" });
    for (const id of [missingId, discord.id, site.id]) {
      const res = await getQuiz(id, admin.cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
  });
});

describe("PUT /api/admin/tasks/:taskId/quiz", () => {
  test("版が一致すれば全体を置き換え、版を 1 進めて新しい問題を返す", async () => {
    const { admin, task } = await createQuiz();
    const before = await quizRow(task.id);
    const res = await putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie);
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminQuiz;
    expect(body.revision).toBe(2);
    expect(body.questions).toEqual(edited);
    const row = await quizRow(task.id);
    expect(row?.revision).toBe(2);
    expect(JSON.parse(row?.questions ?? "null")).toEqual(edited);
    expect(body.updatedAt).toBe(row?.updatedAt);
    expect(row!.updatedAt >= before!.updatedAt).toBe(true);

    // 返ってきた版で続けて編集できる（問題を減らす）
    const again = await putQuiz(task.id, { revision: 2, questions: [edited[0]] }, admin.cookie);
    expect(again.status).toBe(200);
    expect(((await again.json()) as AdminQuiz).revision).toBe(3);
    expect(JSON.parse((await quizRow(task.id))?.questions ?? "null")).toEqual([edited[0]]);
  });

  test("前後の空白は整えて保存する（作成と同じ決まり）", async () => {
    const { admin, task } = await createQuiz();
    const res = await putQuiz(
      task.id,
      { revision: 1, questions: [{ prompt: "  問題  ", choices: [" a", "b "], answerIndex: 0 }] },
      admin.cookie,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as AdminQuiz).questions).toEqual([
      { prompt: "問題", choices: ["a", "b"], answerIndex: 0 },
    ]);
  });

  test("版が違えば 409 edit_conflict で、何も変えない", async () => {
    const { admin, task } = await createQuiz();
    for (const revision of [2, 99]) {
      const res = await putQuiz(task.id, { revision, questions: edited }, admin.cookie);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ ok: false, error: "edit_conflict" });
    }
    const row = await quizRow(task.id);
    expect(row?.revision).toBe(1);
    expect(JSON.parse(row?.questions ?? "null")).toEqual(questions);
  });

  test("2 人の運営が同じ版から編集したら、片方だけが通り、もう片方は 409", async () => {
    const { admin, task } = await createQuiz();
    const other = await loginAsAdmin();
    const results = await Promise.all([
      putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie),
      putQuiz(task.id, { revision: 1, questions: [edited[2]] }, other.cookie),
    ]);
    expect(results.map((res) => res.status).sort()).toEqual([200, 409]);
    expect((await quizRow(task.id))?.revision).toBe(2);
  });

  test("ないタスク・クイズでないタスクは 404", async () => {
    const admin = await loginAsAdmin();
    const discord = await createTask(admin, { submissionMethod: "discord" });
    for (const id of [missingId, discord.id]) {
      const res = await putQuiz(id, { revision: 1, questions: edited }, admin.cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
  });

  test.each([
    ["問題が 0 問", { revision: 1, questions: [] }, [["questions"]]],
    [
      "問題が 11 問",
      { revision: 1, questions: Array.from({ length: 11 }, () => questions[1]) },
      [["questions"]],
    ],
    [
      "選択肢が 1 個",
      { revision: 1, questions: [{ prompt: "問", choices: ["a"], answerIndex: 0 }] },
      [["questions", 0, "choices"]],
    ],
    [
      "選択肢が 5 個",
      {
        revision: 1,
        questions: [{ prompt: "問", choices: ["a", "b", "c", "d", "e"], answerIndex: 0 }],
      },
      [["questions", 0, "choices"]],
    ],
    [
      "正解の番号が範囲外",
      { revision: 1, questions: [{ prompt: "問", choices: ["a", "b"], answerIndex: 2 }] },
      [["questions", 0, "answerIndex"]],
    ],
    [
      "問題文が 201 文字",
      {
        revision: 1,
        questions: [{ prompt: "あ".repeat(201), choices: ["a", "b"], answerIndex: 0 }],
      },
      [["questions", 0, "prompt"]],
    ],
    ["版がない", { questions: edited }, [["revision"]]],
    ["版が 0", { revision: 0, questions: edited }, [["revision"]]],
  ])("%s なら 400 invalid_input（項目の path つき）で、何も変えない", async (_, body, paths) => {
    const { admin, task } = await createQuiz();
    const res = await putQuiz(task.id, body, admin.cookie);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
    expect(json.error).toBe("invalid_input");
    expect(json.issues.map((issue) => issue.path)).toEqual(paths);
    expect((await quizRow(task.id))?.revision).toBe(1);
  });

  test("問題文が 200 文字・選択肢が 4 個・問題が 10 問なら通る", async () => {
    const { admin, task } = await createQuiz();
    const max = { prompt: "あ".repeat(200), choices: ["a", "b", "c", "d"], answerIndex: 3 };
    const res = await putQuiz(
      task.id,
      { revision: 1, questions: Array.from({ length: 10 }, () => max) },
      admin.cookie,
    );
    expect(res.status).toBe(200);
  });

  test("知らない項目は 400、JSON でなければ 415", async () => {
    const { admin, task } = await createQuiz();
    const unknown = await putQuiz(
      task.id,
      { revision: 1, questions: edited, taskId: missingId },
      admin.cookie,
    );
    expect(unknown.status).toBe(400);
    const plain = await request(quizPath(task.id), {
      method: "PUT",
      headers: { "Content-Type": "text/plain", Cookie: admin.cookie },
      body: JSON.stringify({ revision: 1, questions: edited }),
    });
    expect(plain.status).toBe(415);
    expect((await quizRow(task.id))?.revision).toBe(1);
  });
});

describe("挑戦中のメンバーとの競合", () => {
  test("編集の直後に古い版で答えると 409 quiz_changed で、記録も付与も入らない", async () => {
    const { admin, task } = await createQuiz();
    const member = await loginAsMember();
    expect((await join(task.id, member.cookie)).status).toBe(201);
    // メンバーは版 1 の問題を読んでいる
    expect((await detail(task.id, member.cookie)).body.quiz?.revision).toBe(1);

    expect((await putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie)).status).toBe(
      200,
    );
    const res = await answer(task.id, member.cookie, { revision: 1, answers: CORRECT });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "quiz_changed" });
    expect(await attemptsOf(task.id, member.user.id)).toEqual([]);
    expect(await grantsOf(member.user.id)).toEqual([]);
    expect((await progressOf(task.id, member.user.id))[0]?.status).toBe("in_progress");
  });

  test("採点のために読んだあとに編集（PUT）が入ったら、記録も付与も入らず quiz_changed", async () => {
    const { admin, task } = await createQuiz();
    const member = await loginAsMember();
    expect((await join(task.id, member.cookie)).status).toBe(201);
    const read = await readQuiz(db, task.id);
    if (!read?.quiz) throw new Error("クイズを読めませんでした");

    // 読んだあとに、運営が実際の API で問題を編集した
    expect((await putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie)).status).toBe(
      200,
    );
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
    expect((await progressOf(task.id, member.user.id))[0]?.status).toBe("in_progress");
  });

  test("編集のあとは新しい問題で採点する（古い正解では不合格、新しい正解で合格）", async () => {
    const { admin, task } = await createQuiz();
    const member = await loginAsMember();
    expect((await join(task.id, member.cookie)).status).toBe(201);
    expect((await putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie)).status).toBe(
      200,
    );

    // 1 問目と 2 問目の正解は、元の問題の正解とは違う
    const wrong = await answer(task.id, member.cookie, { revision: 2, answers: [1, 0, 1] });
    expect(wrong.status).toBe(200);
    expect(await wrong.json()).toMatchObject({ passed: false, correctCount: 1, questionCount: 3 });

    const right = await answer(task.id, member.cookie, { revision: 2, answers: EDITED_CORRECT });
    expect(right.status).toBe(200);
    expect(await right.json()).toMatchObject({ passed: true, correctCount: 3, questionCount: 3 });
    const attempts = await attemptsOf(task.id, member.user.id);
    expect(attempts.map((a) => a.quizRevision)).toEqual([2, 2]);
  });
});

describe("合格した人", () => {
  test("編集しても、合格した人の進捗・台帳・回答の記録は変わらない", async () => {
    const { admin, task } = await createQuiz();
    const member = await loginAsMember();
    expect((await join(task.id, member.cookie)).status).toBe(201);
    expect((await answer(task.id, member.cookie, { revision: 1, answers: [0, 0] })).status).toBe(
      200,
    );
    const passed = await answer(task.id, member.cookie, { revision: 1, answers: CORRECT });
    expect(await passed.json()).toMatchObject({ passed: true });

    const before = {
      progress: await progressOf(task.id, member.user.id),
      grants: await grantsOf(member.user.id),
      attempts: await attemptsOf(task.id, member.user.id),
    };
    expect(before.progress[0]?.status).toBe("completed");
    expect(before.grants).toHaveLength(1);
    expect(before.attempts).toHaveLength(2);

    expect((await putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie)).status).toBe(
      200,
    );
    expect({
      progress: await progressOf(task.id, member.user.id),
      grants: await grantsOf(member.user.id),
      attempts: await attemptsOf(task.id, member.user.id),
    }).toEqual(before);
  });
});

describe("メンバー向けの応答", () => {
  test("編集のあとも、配る問題に正解は含めない。新しい版と問題を配る", async () => {
    const { admin, task } = await createQuiz();
    const member = await loginAsMember();
    expect((await join(task.id, member.cookie)).status).toBe(201);
    expect((await putQuiz(task.id, { revision: 1, questions: edited }, admin.cookie)).status).toBe(
      200,
    );

    const { text, body } = await detail(task.id, member.cookie);
    expect(text).not.toContain("answerIndex");
    expect(body.quiz).toEqual({
      revision: 2,
      questions: edited.map(({ prompt, choices }) => ({ prompt, choices })),
    });
  });
});
