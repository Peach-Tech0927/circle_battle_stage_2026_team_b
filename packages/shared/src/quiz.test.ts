import { describe, expect, test } from "vitest";
import {
  QUIZ_CHOICE_MAX,
  QUIZ_PROMPT_MAX,
  countCorrect,
  createTaskSchema,
  memberQuizSchema,
  memberTaskDetailSchema,
  adminQuizSchema,
  quizAnswerBodySchema,
  quizAnswerIssues,
  quizEditBodySchema,
  quizQuestionSchema,
  quizQuestionsSchema,
} from "./index";

// クイズ（#75 の PR 3）の共有スキーマ。問題の数・選択肢の数・文字数の境界、作成の本文での quiz の扱い、
// メンバー向けの応答に正解が出ないこと、回答の本文と照らし合わせを確かめる

const question = { prompt: "1 + 1 は？", choices: ["1", "2"], answerIndex: 1 };
const questions = (n: number) => Array.from({ length: n }, () => question);

const growthQuiz = {
  title: "クイズ",
  description: "答える",
  rewardPoints: 10,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "growth",
  submissionMethod: "quiz",
  quiz: { questions: [question] },
} as const;

/** 失敗した issue の path を並べる（成功なら undefined） */
const pathsOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? undefined : result.error?.issues.map((issue) => issue.path.join("."));

describe("quizQuestionsSchema（問題の数）", () => {
  test.each([1, 10])("%i 問は通る", (n) => {
    expect(quizQuestionsSchema.safeParse(questions(n)).success).toBe(true);
  });

  test.each([0, 11])("%i 問は断る", (n) => {
    const result = quizQuestionsSchema.safeParse(questions(n));
    expect(pathsOf(result)).toEqual([""]);
    expect(result.error?.issues[0]?.message).toBe("問題は1〜10問にしてください");
  });

  test("配列でなければ断る", () => {
    expect(quizQuestionsSchema.safeParse({}).success).toBe(false);
  });
});

describe("quizQuestionSchema（問題 1 つ）", () => {
  test.each([2, 4])("選択肢 %i 個は通る", (n) => {
    const choices = Array.from({ length: n }, (_, i) => `選択肢${i}`);
    expect(quizQuestionSchema.safeParse({ ...question, choices }).success).toBe(true);
  });

  test.each([1, 5])("選択肢 %i 個は choices のエラー 1 件で断る", (n) => {
    const choices = Array.from({ length: n }, (_, i) => `選択肢${i}`);
    const result = quizQuestionSchema.safeParse({ ...question, choices, answerIndex: 0 });
    expect(pathsOf(result)).toEqual(["choices"]);
  });

  test.each([
    ["範囲外", 2],
    ["マイナス", -1],
    ["小数", 0.5],
    ["文字列", "1"],
  ])("正解の番号が%sなら answerIndex のエラー", (_, answerIndex) => {
    expect(pathsOf(quizQuestionSchema.safeParse({ ...question, answerIndex }))).toEqual([
      "answerIndex",
    ]);
  });

  test("問題文は 200 文字まで、選択肢は 100 文字まで（コードポイントで数える）", () => {
    expect(QUIZ_PROMPT_MAX).toBe(200);
    expect(QUIZ_CHOICE_MAX).toBe(100);
    const ok = { ...question, prompt: "😀".repeat(200), choices: ["あ".repeat(100), "い"] };
    expect(quizQuestionSchema.safeParse(ok).success).toBe(true);
    expect(
      pathsOf(quizQuestionSchema.safeParse({ ...question, prompt: "あ".repeat(201) })),
    ).toEqual(["prompt"]);
    expect(
      pathsOf(quizQuestionSchema.safeParse({ ...question, choices: ["あ".repeat(101), "い"] })),
    ).toEqual(["choices.0"]);
  });

  test.each([
    ["空", ""],
    ["空白だけ", " 　\t"],
    ["見えない文字だけ", "\u200b"],
    ["改行", "1 行目\n2 行目"],
    ["双方向制御文字", "a\u202eb"],
    ["単独サロゲート", "\ud800"],
  ])("問題文・選択肢が%sなら断る（タスクのタイトルと同じ決まり）", (_, value) => {
    expect(pathsOf(quizQuestionSchema.safeParse({ ...question, prompt: value }))).toEqual([
      "prompt",
    ]);
    expect(pathsOf(quizQuestionSchema.safeParse({ ...question, choices: ["1", value] }))).toEqual([
      "choices.1",
    ]);
  });

  test("前後の空白を取り、NFC にそろえて保存する", () => {
    const parsed = quizQuestionSchema.parse({
      ...question,
      prompt: "  か\u3099  ",
      choices: [" a ", "b"],
    });
    expect(parsed.prompt).toBe("が");
    expect(parsed.choices).toEqual(["a", "b"]);
  });

  test("知らない項目は断る", () => {
    expect(quizQuestionSchema.safeParse({ ...question, extra: 1 }).success).toBe(false);
  });
});

describe("createTaskSchema の quiz", () => {
  test("クイズの成長タスクは問題といっしょに作れる", () => {
    const parsed = createTaskSchema.parse(growthQuiz);
    expect(parsed.submissionMethod).toBe("quiz");
    expect(parsed.quiz?.questions).toEqual([question]);
  });

  test("クイズなのに問題がなければ quiz のエラー", () => {
    const { quiz: _, ...noQuiz } = growthQuiz;
    expect(pathsOf(createTaskSchema.safeParse(noQuiz))).toEqual(["quiz"]);
  });

  test.each(["discord", "site"])("%s のタスクに問題を送ったら quiz のエラー", (method) => {
    expect(
      pathsOf(createTaskSchema.safeParse({ ...growthQuiz, submissionMethod: method })),
    ).toEqual(["quiz"]);
  });

  test("貢献タスクはクイズにできない", () => {
    expect(pathsOf(createTaskSchema.safeParse({ ...growthQuiz, type: "contribution" }))).toContain(
      "submissionMethod",
    );
  });

  test("問題のエラーは、問題の位置の path で返る", () => {
    const result = createTaskSchema.safeParse({
      ...growthQuiz,
      quiz: { questions: [question, { ...question, prompt: "" }] },
    });
    expect(pathsOf(result)).toEqual(["quiz.questions.1.prompt"]);
  });
});

describe("メンバー向けの応答に正解を出さない", () => {
  test("memberQuizSchema は answerIndex を落とす", () => {
    const parsed = memberQuizSchema.parse({ revision: 1, questions: [question] });
    expect(JSON.stringify(parsed)).not.toContain("answerIndex");
  });

  test("memberTaskDetailSchema は quiz と ownQuiz を持つ", () => {
    expect(Object.keys(memberTaskDetailSchema.shape)).toEqual(
      expect.arrayContaining(["quiz", "ownQuiz"]),
    );
  });
});

describe("回答", () => {
  test("本文は { revision, answers }", () => {
    expect(quizAnswerBodySchema.safeParse({ revision: 1, answers: [0, 1] }).success).toBe(true);
    expect(pathsOf(quizAnswerBodySchema.safeParse({ revision: 0, answers: [0] }))).toEqual([
      "revision",
    ]);
    expect(pathsOf(quizAnswerBodySchema.safeParse({ revision: 1, answers: [] }))).toEqual([
      "answers",
    ]);
    expect(pathsOf(quizAnswerBodySchema.safeParse({ revision: 1, answers: [-1] }))).toEqual([
      "answers.0",
    ]);
    expect(quizAnswerBodySchema.safeParse({ revision: 1, answers: [0], x: 1 }).success).toBe(false);
  });

  test("答えの数が問題と違う・範囲外の番号は issue を返す", () => {
    const qs = [question, { ...question, choices: ["a", "b", "c"] }];
    expect(quizAnswerIssues(qs, [1, 2])).toEqual([]);
    expect(quizAnswerIssues(qs, [1]).map((issue) => issue.path)).toEqual([["answers"]]);
    expect(quizAnswerIssues(qs, [2, 3]).map((issue) => issue.path)).toEqual([
      ["answers", 0],
      ["answers", 1],
    ]);
  });

  test("正解の数を数える", () => {
    const qs = [question, { ...question, answerIndex: 0 }];
    expect(countCorrect(qs, [1, 0])).toBe(2);
    expect(countCorrect(qs, [1, 1])).toBe(1);
  });
});

describe("quizEditBodySchema（問題の編集の本文、#75 の PR 4）", () => {
  test("版と問題を送れば通る。問題の決まりは作成と同じ", () => {
    expect(quizEditBodySchema.safeParse({ revision: 1, questions: questions(1) }).success).toBe(
      true,
    );
    expect(quizEditBodySchema.safeParse({ revision: 3, questions: questions(10) }).success).toBe(
      true,
    );
    expect(pathsOf(quizEditBodySchema.safeParse({ revision: 1, questions: [] }))).toEqual([
      "questions",
    ]);
    expect(
      pathsOf(quizEditBodySchema.safeParse({ revision: 1, questions: questions(11) })),
    ).toEqual(["questions"]);
    expect(
      pathsOf(
        quizEditBodySchema.safeParse({
          revision: 1,
          questions: [{ ...question, prompt: "あ".repeat(QUIZ_PROMPT_MAX + 1) }],
        }),
      ),
    ).toEqual(["questions.0.prompt"]);
  });

  test.each([
    ["版がない", { questions: questions(1) }],
    ["版が 0", { revision: 0, questions: questions(1) }],
    ["版が小数", { revision: 1.5, questions: questions(1) }],
    ["版が文字列", { revision: "1", questions: questions(1) }],
  ])("%s なら revision の issue", (_, body) => {
    expect(pathsOf(quizEditBodySchema.safeParse(body))).toEqual(["revision"]);
  });

  test("知らない項目と、問題がないのは断る", () => {
    expect(
      quizEditBodySchema.safeParse({ revision: 1, questions: questions(1), taskId: "x" }).success,
    ).toBe(false);
    expect(pathsOf(quizEditBodySchema.safeParse({ revision: 1 }))).toEqual(["questions"]);
  });
});

describe("adminQuizSchema（運営が読むクイズ）", () => {
  test("正解を含めて返す", () => {
    const parsed = adminQuizSchema.parse({
      revision: 2,
      questions: [question],
      updatedAt: "2026-12-19T00:00:00.000Z",
    });
    expect(parsed.questions[0]?.answerIndex).toBe(1);
  });
});
