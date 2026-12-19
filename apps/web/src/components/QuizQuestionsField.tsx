import {
  QUIZ_CHOICES_MAX,
  QUIZ_CHOICES_MIN,
  QUIZ_CHOICE_MAX,
  QUIZ_PROMPT_MAX,
  QUIZ_QUESTIONS_MAX,
  type QuizInput,
  type QuizQuestion,
} from "@app/shared";
import { useEffect, useRef } from "react";
import { Button, focusRing } from "./Button";
import { Field, RequirementMark, describedBy } from "./FormField";
import { borderFor, inputClass } from "./formStyles";
import { RemainingCount } from "./RemainingCount";

// クイズの問題の入力（#75）。タスクの作成（AdminTaskNewPage）で使い、クイズの編集（#75 の PR 4）でも使い回す。
// 値（questions）とエラー（errors）は props で受け取り、状態は持たない（フォームの状態は呼ぶ側の画面が持つ）。
// 入力の決まりは、送る前に呼ぶ側が API と同じ createTaskSchema（quizInputSchema）で確かめ、エラーを errors で渡す。

/** 入力中の選択肢 1 つ。key は並べ替え・削除で入力欄を取り違えないための、画面の中だけの ID */
export type QuizChoiceDraft = { key: string; text: string };

/** 入力中の問題 1 つ。answerIndex は正解に選んだ選択肢の位置（まだ選んでいなければ null） */
export type QuizQuestionDraft = {
  key: string;
  prompt: string;
  choices: QuizChoiceDraft[];
  answerIndex: number | null;
};

/**
 * 項目ごとのエラー。キーは quiz.questions より下の path を . でつないだもの
 * （"" は問題の数、"0.prompt" は 1 問目の問題文、"0.choices" は 1 問目の選択肢の数、"0.choices.1" は 2 つ目の選択肢、"0.answerIndex" は正解）
 */
export type QuizErrors = Record<string, string>;

let nextKey = 0;
const newKey = () => `quiz-${nextKey++}`;

/** 新しい問題（選択肢は最少の 2 つ、正解は未選択） */
export function emptyQuestion(): QuizQuestionDraft {
  return {
    key: newKey(),
    prompt: "",
    choices: Array.from({ length: QUIZ_CHOICES_MIN }, () => ({ key: newKey(), text: "" })),
    answerIndex: null,
  };
}

/**
 * 保存した問題（API の応答）を、入力中の問題にする。クイズの編集（AdminQuizEditPage）で、読み込んだ問題を入力欄に入れるのに使う。
 * previous を渡すと、同じ位置の問題・選択肢の key を使い回す（保存のあとに入力欄を作り直さず、フォーカスを保つため）
 */
export function toQuizDrafts(
  questions: readonly QuizQuestion[],
  previous: readonly QuizQuestionDraft[] = [],
): QuizQuestionDraft[] {
  return questions.map((question, q) => ({
    key: previous[q]?.key ?? newKey(),
    prompt: question.prompt,
    choices: question.choices.map((text, c) => ({
      key: previous[q]?.choices[c]?.key ?? newKey(),
      text,
    })),
    answerIndex: question.answerIndex,
  }));
}

/** 入力中の問題を、API に送る形にする。正解が未選択なら answerIndex を送らず、スキーマの「正解を選んでください」にする */
export function toQuizInput(
  questions: readonly QuizQuestionDraft[],
): Record<keyof QuizInput, unknown> {
  return {
    questions: questions.map((question) => ({
      prompt: question.prompt,
      choices: question.choices.map((choice) => choice.text),
      answerIndex: question.answerIndex ?? undefined,
    })),
  };
}

/**
 * zod の issue のうち、quiz.questions より下のものを QuizErrors にする（同じ項目には最初の 1 つだけ）。
 * path の先頭（["quiz", "questions"]）は呼ぶ側の画面ごとに違うので、prefix で渡す
 */
export function toQuizErrors(
  issues: readonly { path: readonly unknown[]; message: string }[],
  prefix: readonly string[],
): QuizErrors {
  const errors: QuizErrors = {};
  for (const issue of issues) {
    if (!prefix.every((part, index) => issue.path[index] === part)) continue;
    const key = issue.path.slice(prefix.length).join(".");
    errors[key] ??= issue.message;
  }
  return errors;
}

/** 入力欄の id。エラーの要約から移るときと、追加・削除のあとのフォーカスの移し先に使う */
const promptId = (id: string, q: number) => `${id}-${q}-prompt`;
const choiceId = (id: string, q: number, c: number) => `${id}-${q}-choice-${c}`;
const answerId = (id: string, q: number, c: number) => `${id}-${q}-answer-${c}`;
const moveId = (id: string, q: number, direction: "up" | "down") => `${id}-${q}-${direction}`;

/** エラーのある最初の入力欄の id（画面の並び順）。エラーの要約のリンクから移る先 */
export function firstQuizErrorId(
  id: string,
  questions: readonly QuizQuestionDraft[],
  errors: QuizErrors,
): string | undefined {
  for (const [q, question] of questions.entries()) {
    if (errors[`${q}.prompt`]) return promptId(id, q);
    for (const c of question.choices.keys()) {
      if (errors[`${q}.choices.${c}`]) return choiceId(id, q, c);
    }
    if (errors[`${q}.choices`] || errors[`${q}.answerIndex`]) return answerId(id, q, 0);
  }
  if (errors[""]) return promptId(id, 0);
  return undefined;
}

/**
 * 問題の入力の枠。問題ごとに「問題 N」のまとまりを作り、問題文、選択肢（左に「正解」のラジオ）、追加・削除のボタンを並べる。
 * onChange は新しい問題の一覧を渡す。clearErrors は、直し始めた項目のエラーを消すときに、消す項目のキーを渡す
 * （null なら全部。問題・選択肢の追加と削除では位置がずれるので、全部消す）
 */
export function QuizQuestionsField({
  id,
  questions,
  errors,
  readOnly = false,
  reorderable = false,
  onChange,
  clearErrors,
}: {
  id: string;
  questions: readonly QuizQuestionDraft[];
  errors: QuizErrors;
  /** 送信中は入力欄を readOnly にする（disabled にするとフォーカスが外れる） */
  readOnly?: boolean;
  /** 問題の並べ替え（「上へ」「下へ」）を出す。クイズの編集（AdminQuizEditPage）で使い、作成画面では出さない */
  reorderable?: boolean;
  onChange: (questions: QuizQuestionDraft[]) => void;
  clearErrors: (keys: string[] | null) => void;
}) {
  /** 追加・削除のあとにフォーカスを移す入力欄の id。押したボタンが消えることがあるので、描画のあとに移す */
  const focusAfter = useRef<string | null>(null);
  useEffect(() => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (target) document.getElementById(target)?.focus();
  }, [questions]);

  function updateQuestion(q: number, next: Partial<QuizQuestionDraft>, cleared: string[] | null) {
    onChange(
      questions.map((question, index) => (index === q ? { ...question, ...next } : question)),
    );
    clearErrors(cleared);
  }

  function addQuestion() {
    if (readOnly) return;
    focusAfter.current = promptId(id, questions.length);
    onChange([...questions, emptyQuestion()]);
    clearErrors([""]);
  }

  function removeQuestion(q: number) {
    if (readOnly) return;
    // 消した位置の問題（最後なら 1 つ前の問題）の問題文へ移る
    focusAfter.current = promptId(id, Math.min(q, questions.length - 2));
    onChange(questions.filter((_, index) => index !== q));
    clearErrors(null);
  }

  /**
   * 問題を 1 つ上か下へ動かす。端の問題では何もしない（ボタンは aria-disabled で残し、フォーカスの行き先を消さない）。
   * 動かしたあとは、動かした問題の同じボタンへフォーカスを移す（続けて押せば、さらに動かせる）
   */
  function moveQuestion(q: number, direction: "up" | "down") {
    const to = direction === "up" ? q - 1 : q + 1;
    const moving = questions[q];
    const other = questions[to];
    if (readOnly || !moving || !other) return;
    focusAfter.current = moveId(id, to, direction);
    onChange(
      questions.map((question, index) => (index === q ? other : index === to ? moving : question)),
    );
    // エラーのキーは問題の位置で決まるので、位置がずれたら全部消す
    clearErrors(null);
  }

  function addChoice(q: number) {
    const question = questions[q];
    if (readOnly || !question) return;
    focusAfter.current = choiceId(id, q, question.choices.length);
    updateQuestion(q, { choices: [...question.choices, { key: newKey(), text: "" }] }, null);
  }

  function removeChoice(q: number, c: number) {
    const question = questions[q];
    if (readOnly || !question) return;
    focusAfter.current = choiceId(id, q, Math.max(c - 1, 0));
    // 正解に選んでいた選択肢を消したら未選択に、それより前を消したら正解の位置を 1 つ詰める
    const answer = question.answerIndex;
    const answerIndex = answer === null || answer === c ? null : answer > c ? answer - 1 : answer;
    updateQuestion(
      q,
      { choices: question.choices.filter((_, index) => index !== c), answerIndex },
      null,
    );
  }

  const listError = errors[""];
  return (
    <fieldset
      id={id}
      className="flex w-full flex-col gap-4"
      aria-describedby={describedBy(id, true, listError)["aria-describedby"]}
    >
      <legend className="font-bold text-ink">
        問題
        <RequirementMark required />
      </legend>
      <p id={`${id}-hint`} className="text-sm text-ink-muted">
        1〜{QUIZ_QUESTIONS_MAX} 問。選択肢は {QUIZ_CHOICES_MIN}〜{QUIZ_CHOICES_MAX} 個で、正解を 1
        つ選びます。メンバーが全問正解すると完了になります。
      </p>

      {questions.map((question, q) => {
        const choicesError = errors[`${q}.choices`] ?? errors[`${q}.answerIndex`];
        const choicesErrorId = `${id}-${q}-choices-error`;
        const choicesHintId = `${id}-${q}-choices-hint`;
        return (
          <fieldset key={question.key} className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
            {/* legend は fieldset の最初の子に置く決まりなので、削除のボタンは次の行に置く */}
            <legend className="font-bold text-ink">問題 {q + 1}</legend>
            {questions.length > 1 && (
              <div className="-mt-2 flex flex-wrap justify-end gap-3">
                {/* 並べ替え（編集の画面だけ）。端の問題でもボタンは消さず aria-disabled にし、動かしたあとのフォーカスの行き先を残す */}
                {reorderable && (
                  <>
                    <Button
                      id={moveId(id, q, "up")}
                      variant="text"
                      size="sm"
                      onClick={() => moveQuestion(q, "up")}
                      aria-disabled={readOnly || q === 0}
                    >
                      上へ
                      <span className="sr-only">（問題 {q + 1}）</span>
                    </Button>
                    <Button
                      id={moveId(id, q, "down")}
                      variant="text"
                      size="sm"
                      onClick={() => moveQuestion(q, "down")}
                      aria-disabled={readOnly || q === questions.length - 1}
                    >
                      下へ
                      <span className="sr-only">（問題 {q + 1}）</span>
                    </Button>
                  </>
                )}
                <Button
                  variant="text"
                  size="sm"
                  onClick={() => removeQuestion(q)}
                  aria-disabled={readOnly}
                >
                  この問題を削除
                  <span className="sr-only">（問題 {q + 1}）</span>
                </Button>
              </div>
            )}

            <Field
              id={promptId(id, q)}
              label="問題文"
              required
              hint={`${QUIZ_PROMPT_MAX}文字以内`}
              error={errors[`${q}.prompt`]}
              count={
                <RemainingCount
                  id={promptId(id, q)}
                  value={question.prompt}
                  max={QUIZ_PROMPT_MAX}
                />
              }
            >
              <input
                id={promptId(id, q)}
                type="text"
                value={question.prompt}
                readOnly={readOnly}
                onChange={(e) => updateQuestion(q, { prompt: e.target.value }, [`${q}.prompt`])}
                className={`${inputClass} ${borderFor(errors[`${q}.prompt`])}`}
                {...describedBy(promptId(id, q), true, errors[`${q}.prompt`], true)}
              />
            </Field>

            {/* 選択肢の数と正解のエラーは、選択肢のまとまり全体に結び付ける。
                補足は legend に入れるとまとまりの名前が長くなるので、説明として結び付ける */}
            <fieldset
              className="flex flex-col gap-2"
              aria-describedby={choicesError ? `${choicesHintId} ${choicesErrorId}` : choicesHintId}
            >
              <legend className="font-bold text-ink">選択肢と正解</legend>
              <p id={choicesHintId} className="text-sm text-ink-muted">
                {QUIZ_CHOICE_MAX}文字以内。正解の選択肢の「正解」を選びます
              </p>
              {question.choices.map((choice, c) => {
                const error = errors[`${q}.choices.${c}`];
                return (
                  <div key={choice.key} className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                      <label className="flex min-h-11 cursor-pointer items-center gap-2">
                        <input
                          id={answerId(id, q, c)}
                          type="radio"
                          name={`${id}-${q}-answer`}
                          checked={question.answerIndex === c}
                          onChange={() => {
                            if (readOnly) return;
                            updateQuestion(q, { answerIndex: c }, [
                              `${q}.answerIndex`,
                              `${q}.choices`,
                            ]);
                          }}
                          aria-invalid={choicesError ? true : undefined}
                          className={`size-5 accent-pink-700 ${focusRing}`}
                        />
                        正解
                        <span className="sr-only">（選択肢 {c + 1}）</span>
                      </label>
                      <input
                        id={choiceId(id, q, c)}
                        type="text"
                        aria-label={`選択肢 ${c + 1}`}
                        value={choice.text}
                        readOnly={readOnly}
                        onChange={(e) =>
                          updateQuestion(
                            q,
                            {
                              choices: question.choices.map((item, index) =>
                                index === c ? { ...item, text: e.target.value } : item,
                              ),
                            },
                            [`${q}.choices.${c}`],
                          )
                        }
                        className={`${inputClass} min-w-0 flex-1 ${borderFor(error)}`}
                        {...describedBy(choiceId(id, q, c), false, error)}
                      />
                      {question.choices.length > QUIZ_CHOICES_MIN && (
                        <Button
                          variant="text"
                          size="sm"
                          onClick={() => removeChoice(q, c)}
                          aria-disabled={readOnly}
                        >
                          削除
                          <span className="sr-only">（選択肢 {c + 1}）</span>
                        </Button>
                      )}
                    </div>
                    {error && (
                      <p
                        id={`${choiceId(id, q, c)}-error`}
                        className="text-sm font-bold text-red-700"
                      >
                        ＊{error}
                      </p>
                    )}
                  </div>
                );
              })}
              {question.choices.length < QUIZ_CHOICES_MAX && (
                <div>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => addChoice(q)}
                    aria-disabled={readOnly}
                  >
                    選択肢を追加
                    <span className="sr-only">（問題 {q + 1}）</span>
                  </Button>
                </div>
              )}
              {choicesError && (
                <p id={choicesErrorId} className="text-sm font-bold text-red-700">
                  ＊{choicesError}
                </p>
              )}
            </fieldset>
          </fieldset>
        );
      })}

      {questions.length < QUIZ_QUESTIONS_MAX && (
        <div>
          <Button variant="outline" onClick={addQuestion} aria-disabled={readOnly}>
            問題を追加
          </Button>
        </div>
      )}
      {listError && (
        <p id={`${id}-error`} className="text-sm font-bold text-red-700">
          ＊{listError}
        </p>
      )}
    </fieldset>
  );
}
