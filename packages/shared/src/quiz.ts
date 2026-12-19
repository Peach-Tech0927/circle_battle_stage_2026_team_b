import { taskText } from "./text";
import { z } from "./zod";

// クイズ（#75）。成長タスクの提出のしかたの 1 つで、メンバーが選択式の問題に答え、全問正解ならサーバーが完了にしてポイントを付ける。
// 問題は quizzes.questions に 1 つの JSON として持ち、書くとき（作成）と読むとき（配る・採点する）の両方でこのスキーマで確かめる。
// 正解（answerIndex）は運営の入力と保存にだけあり、メンバー向けの応答のスキーマ（memberQuizSchema）には項目として持たせない。
// index.ts がこのファイルを re-export する。index.ts からは import しない（循環するため。MyProgress を含む応答は index.ts で組む）

/** 1 つのクイズの問題の数の下限・上限 */
export const QUIZ_QUESTIONS_MIN = 1;
export const QUIZ_QUESTIONS_MAX = 10;
/** 1 問の選択肢の数の下限・上限 */
export const QUIZ_CHOICES_MIN = 2;
export const QUIZ_CHOICES_MAX = 4;
/** 問題文の上限（文字数）。数え方はタスクのタイトルと同じ（taskText。改行は使えない） */
export const QUIZ_PROMPT_MAX = 200;
/** 選択肢の上限（文字数） */
export const QUIZ_CHOICE_MAX = 100;

/**
 * 問題 1 つ（運営の入力と保存の形）。answerIndex は正解の選択肢の番号（0 から）。
 * 選択肢の数と正解の番号の範囲は superRefine で数える（配列の .min()・.max() は失敗するとそこで検証を打ち切り、
 * ほかの項目のエラーが出なくなるため。validation-checks の「オブジェクトの形」）
 */
export const quizQuestionSchema = z
  .strictObject(
    {
      prompt: taskText("問題文", QUIZ_PROMPT_MAX, false),
      choices: z.array(
        taskText("選択肢", QUIZ_CHOICE_MAX, false),
        "選択肢は配列で指定してください",
      ),
      answerIndex: z
        .number("正解を選んでください")
        .int("正解は選択肢の番号（整数）で指定してください")
        .min(0, "正解は選択肢の番号（0 以上）で指定してください"),
    },
    "問題は { prompt, choices, answerIndex } の形で指定してください",
  )
  .superRefine((value, ctx) => {
    const count = value.choices.length;
    if (count < QUIZ_CHOICES_MIN || count > QUIZ_CHOICES_MAX) {
      ctx.addIssue({
        code: "custom",
        path: ["choices"],
        message: `選択肢は${QUIZ_CHOICES_MIN}〜${QUIZ_CHOICES_MAX}個にしてください`,
      });
      return;
    }
    if (value.answerIndex >= count) {
      ctx.addIssue({ code: "custom", path: ["answerIndex"], message: "正解を選んでください" });
    }
  });
export type QuizQuestion = z.infer<typeof quizQuestionSchema>;

/** 問題の一覧（運営の入力と、quizzes.questions に保存する JSON の形）。数は superRefine で数える */
export const quizQuestionsSchema = z
  .array(quizQuestionSchema, "問題は配列で指定してください")
  .superRefine((value, ctx) => {
    if (value.length < QUIZ_QUESTIONS_MIN || value.length > QUIZ_QUESTIONS_MAX) {
      ctx.addIssue({
        code: "custom",
        message: `問題は${QUIZ_QUESTIONS_MIN}〜${QUIZ_QUESTIONS_MAX}問にしてください`,
      });
    }
  });

/**
 * タスクの作成（POST /api/admin/tasks）で、提出のしかたがクイズのときに送る問題。
 * 編集（PUT /api/admin/tasks/:taskId/quiz）も同じ quizQuestionsSchema で questions を受け取る
 */
export const quizInputSchema = z.strictObject(
  { questions: quizQuestionsSchema },
  "クイズは { questions } の形で指定してください",
);
export type QuizInput = z.infer<typeof quizInputSchema>;

/** 版（quizzes.revision）。回答と編集の本文で、読んだときの版として送る */
const quizRevisionInput = z
  .number("版は整数で指定してください")
  .int("版は整数で指定してください")
  .min(1, "版は1以上で指定してください");

/**
 * クイズの問題の編集（PUT /api/admin/tasks/:taskId/quiz、#75 の PR 4）の本文。
 * revision は読み込んだときの版で、いまの版と違えば 409 edit_conflict（ほかの運営が先に編集した）。
 * questions は作成と同じ決まりで、全体を置き換える（問題の追加・削除・並べ替え・文と正解の変更をまとめて送る）
 */
export const quizEditBodySchema = z.strictObject(
  { revision: quizRevisionInput, questions: quizQuestionsSchema },
  "本文は { revision, questions } の形で指定してください",
);
export type QuizEditBody = z.infer<typeof quizEditBodySchema>;

/**
 * 運営が読む・保存したクイズ（GET・PUT /api/admin/tasks/:taskId/quiz の応答）。正解（answerIndex）を含むので、運営の API だけで返す。
 * questions は保存のときに quizQuestionsSchema で確かめた形なので、ここでは形だけを見る
 */
export const adminQuizSchema = z.object({
  revision: z.number().int().min(1),
  questions: z.array(
    z.object({
      prompt: z.string(),
      choices: z.array(z.string()),
      answerIndex: z.number().int().nonnegative(),
    }),
  ),
  updatedAt: z.string(),
});
export type AdminQuiz = z.infer<typeof adminQuizSchema>;

/**
 * メンバーに配るクイズ（GET /api/tasks/:taskId の quiz）。方式がクイズで、本人が参加中のときだけ返す。
 * 正解（answerIndex）は項目として持たせない（z.object は知らない項目を落とすので、保存した形をそのまま渡しても出ていかない）。
 * revision は回答のときに送り返す版で、問題が編集されていたら 409 quiz_changed になる
 */
export const memberQuizSchema = z.object({
  revision: z.number().int().min(1),
  questions: z.array(z.object({ prompt: z.string(), choices: z.array(z.string()) })),
});
export type MemberQuiz = z.infer<typeof memberQuizSchema>;

/**
 * 回答（POST /api/tasks/:taskId/participation/quiz-answers）の本文。
 * revision は配られたクイズの版、answers は問題ごとに選んだ選択肢の番号（0 から）。
 * 答えの数が問題の数と合うか・番号が選択肢の範囲にあるかは、問題を読んだ API が確かめる（400）
 */
export const quizAnswerBodySchema = z.strictObject(
  {
    revision: quizRevisionInput,
    answers: z
      .array(
        z
          .number("答えは選択肢の番号（整数）で指定してください")
          .int("答えは選択肢の番号（整数）で指定してください")
          .min(0, "答えは選択肢の番号（0 以上）で指定してください"),
        "答えは配列で指定してください",
      )
      .superRefine((value, ctx) => {
        if (value.length < QUIZ_QUESTIONS_MIN || value.length > QUIZ_QUESTIONS_MAX) {
          ctx.addIssue({ code: "custom", message: "すべての問題に答えてください" });
        }
      }),
  },
  "本文は { revision, answers } の形で指定してください",
);
export type QuizAnswerBody = z.infer<typeof quizAnswerBodySchema>;

/** 採点の結果。どの問題を間違えたかは返さない（正解が分かってしまうため）。index.ts で進捗を足して応答にする */
export const quizResultSchema = z.object({
  /** 全問正解か。true なら完了になり、ポイントが付いた */
  passed: z.boolean(),
  correctCount: z.number().int().nonnegative(),
  questionCount: z.number().int().min(1),
});

/** 回答の答えの数と番号を、問題と照らし合わせる。合わなければ zod の issue と同じ形のエラーを返す（API の 400） */
export function quizAnswerIssues(
  questions: readonly { choices: readonly string[] }[],
  answers: readonly number[],
): { code: "custom"; path: (string | number)[]; message: string }[] {
  if (answers.length !== questions.length) {
    return [{ code: "custom", path: ["answers"], message: "すべての問題に答えてください" }];
  }
  return answers.flatMap((answer, index) =>
    answer < (questions[index]?.choices.length ?? 0)
      ? []
      : [{ code: "custom", path: ["answers", index], message: "選択肢の番号が正しくありません" }],
  );
}

/** 正解の数を数える。questions は保存した形（正解つき）。答えの数と範囲は quizAnswerIssues で確かめてから呼ぶ */
export function countCorrect(
  questions: readonly QuizQuestion[],
  answers: readonly number[],
): number {
  return questions.filter((question, index) => question.answerIndex === answers[index]).length;
}
