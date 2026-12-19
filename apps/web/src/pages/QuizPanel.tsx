import { type MemberQuiz, type MemberTaskDetail, quizAnswerResponseSchema } from "@app/shared";
import { type ReactNode, type RefObject, useEffect, useId, useRef, useState } from "react";
import { client, RATE_LIMITED_MESSAGE } from "../api";
import type { ActionResultValue } from "../components/ActionResult";
import { Button, focusRing } from "../components/Button";
import { type ConflictBody, conflictMessage } from "../taskDisplay";

// タスク詳細の「あなたの状態」の、クイズ（#75）の部分。TaskDetailPage から、方式がクイズのときに呼ぶ。
// 参加中は問題ごとに問題文と選択肢（ラジオ）を出し、「回答する」で送る。全問正解なら完了になる。
// 不合格のあとは正解の数を出し、選んだ答えは残す（読み直しのあいだも、この部品は作り直さない）。
// 問題が更新されていた（409 quiz_changed）ら、読み直して新しい問題に差し替える（版が変わると答えを空に戻す）。
// 回答の操作は、ページの操作（参加・辞退）と同じ runningRef で二重送信を止め、結果はページの ActionResult に出す。

/** 回答の結果の見出し */
const FAILED_TITLE = "回答できませんでした";

/** 正解の数の文。不合格の結果と、そのあと問題の上に出す文で同じものを使う */
const scoreText = (correct: number, total: number) =>
  `${total} 問中 ${correct} 問正解でした。もう一度答えられます。`;

export function QuizPanel({
  task,
  leaveButton,
  busy,
  runningRef,
  onRunning,
  onResult,
  reload,
}: {
  task: MemberTaskDetail;
  /** ページの「辞退する」ボタン（確認はページが出す） */
  leaveButton: ReactNode;
  /** ページの操作の実行中か、辞退の確認を開いているか。そのあいだは回答を受け付けない */
  busy: boolean;
  /** ページと共有する「操作の実行中」。同じ描画のうちに続けて押されても、二重に送らない */
  runningRef: RefObject<boolean>;
  /** 回答を送り始めた・終えたことをページに伝える（ページは実行中のあいだ、ほかのボタンを押せなくする） */
  onRunning: (running: boolean) => void;
  /** 結果をページの ActionResult に出す */
  onResult: (result: ActionResultValue | null) => void;
  /** 詳細を読み直す */
  reload: () => Promise<void>;
}) {
  const status = task.myProgress?.status;
  if (status === "completed") return <p>全問正解しました。お疲れさまでした。</p>;
  if (status !== "in_progress" || !task.quiz) return null;
  // 版が変わったら（問題が更新されたら）答えを空に戻すため、版を key にして作り直す
  return (
    <QuizForm
      key={task.quiz.revision}
      taskId={task.id}
      quiz={task.quiz}
      leaveButton={leaveButton}
      busy={busy}
      runningRef={runningRef}
      onRunning={onRunning}
      onResult={onResult}
      reload={reload}
    />
  );
}

function QuizForm({
  taskId,
  quiz,
  leaveButton,
  busy,
  runningRef,
  onRunning,
  onResult,
  reload,
}: {
  taskId: string;
  quiz: MemberQuiz;
  leaveButton: ReactNode;
  busy: boolean;
  runningRef: RefObject<boolean>;
  onRunning: (running: boolean) => void;
  onResult: (result: ActionResultValue | null) => void;
  reload: () => Promise<void>;
}) {
  const id = useId();
  /** 問題ごとに選んだ選択肢の番号。まだ選んでいなければ null */
  const [answers, setAnswers] = useState<(number | null)[]>(() => quiz.questions.map(() => null));
  /** 答えを選んでいない問題（送る前に確かめる）。その問題の下にエラーを出す */
  const [missing, setMissing] = useState<number[]>([]);
  /** 直前の回答が不合格だったときの正解の数。問題の上に出し、次に送るまで残す */
  const [score, setScore] = useState<{ correct: number; total: number } | null>(null);
  const [sending, setSending] = useState(false);
  /** 画面を離れたあとに応答が届いても、state を書き換えない */
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  function choose(question: number, choice: number) {
    if (sending) return;
    setAnswers((prev) => prev.map((value, index) => (index === question ? choice : value)));
    setMissing((prev) => prev.filter((index) => index !== question));
  }

  async function submit() {
    if (runningRef.current || busy) return;
    const unanswered = answers.flatMap((value, index) => (value === null ? [index] : []));
    if (unanswered.length > 0) {
      onResult(null);
      setMissing(unanswered);
      // 最初の選んでいない問題の、最初の選択肢へ移る
      document.getElementById(`${id}-${unanswered[0]}-0`)?.focus();
      return;
    }
    runningRef.current = true;
    setSending(true);
    onRunning(true);
    onResult(null);
    try {
      const res = await client.api.tasks[":taskId"].participation["quiz-answers"].$post({
        param: { taskId },
        json: { revision: quiz.revision, answers: answers.map((value) => value ?? 0) },
      });
      if (!alive.current) return;
      if (res.ok) {
        const body = quizAnswerResponseSchema.parse(await res.json());
        if (body.passed) {
          onResult({
            kind: "success",
            title: "全問正解しました",
            message: "このタスクは完了になり、ポイントが付きました。",
          });
        } else {
          setScore({ correct: body.correctCount, total: body.questionCount });
          onResult({
            kind: "error",
            title: "全問正解ではありませんでした",
            message: scoreText(body.correctCount, body.questionCount),
          });
        }
        // 合格なら完了の表示に、不合格でも最新の状態に合わせる（選んだ答えは、この部品が残す）
        await reload();
        return;
      }
      // requireUser が返す 401 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 409) {
        const body: ConflictBody = await res.json();
        onResult({
          kind: "error",
          title: FAILED_TITLE,
          message:
            body.error === "quiz_changed"
              ? "問題が更新されました。読み直してください。新しい問題を表示しています。"
              : `${conflictMessage(body)}最新の状態を表示しています。`,
        });
        await reload();
        return;
      }
      if (status === 404) {
        // タスクが消えていれば、読み直すと「見つかりません」になる
        await reload();
        return;
      }
      if (status === 401) {
        onResult({ kind: "unauthorized" });
        return;
      }
      if (status === 429) {
        onResult({ kind: "error", title: FAILED_TITLE, message: RATE_LIMITED_MESSAGE });
        return;
      }
      // 400（答えの数・番号が問題と合わない）は、表示中の問題が古いときに起きる。読み直して最新に合わせる
      if (status === 400) {
        onResult({
          kind: "error",
          title: FAILED_TITLE,
          message: "答えを受け付けられませんでした。最新の問題を表示しています。",
        });
        await reload();
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      console.error("クイズの回答に失敗しました", e);
      onResult({
        kind: "error",
        title: FAILED_TITLE,
        message: "処理に失敗しました。もう一度お試しください。",
      });
    } finally {
      runningRef.current = false;
      onRunning(false);
      if (alive.current) setSending(false);
    }
  }

  return (
    <>
      <p>全問正解で完了になります。すべての問題に答えて「回答する」を押してください。</p>
      {score && <p className="font-bold">{scoreText(score.correct, score.total)}</p>}
      {quiz.questions.map((question, q) => {
        const error = missing.includes(q);
        const errorId = `${id}-${q}-error`;
        return (
          <fieldset
            // 問題は版ごとに決まっていて、並びは変わらない（版が変われば部品ごと作り直す）ので、位置を key にする
            key={q}
            className="flex w-full flex-col gap-2 rounded-2xl bg-sand-50 p-4"
            aria-describedby={error ? errorId : undefined}
          >
            <legend className="float-left mb-1 w-full min-w-0 font-bold break-all text-ink">
              <span className="mr-2 text-sm text-ink-muted">問題 {q + 1}</span>
              {question.prompt}
            </legend>
            {question.choices.map((choice, c) => (
              <label
                // 選択肢も版の中で変わらない
                key={c}
                className="flex min-h-11 min-w-0 cursor-pointer items-center gap-2 break-all"
              >
                <input
                  id={`${id}-${q}-${c}`}
                  type="radio"
                  name={`${id}-${q}`}
                  checked={answers[q] === c}
                  onChange={() => choose(q, c)}
                  aria-invalid={error || undefined}
                  className={`size-5 shrink-0 accent-pink-700 ${focusRing}`}
                />
                {choice}
              </label>
            ))}
            {error && (
              <p id={errorId} className="text-sm font-bold text-red-700">
                ＊答えを選んでください
              </p>
            )}
          </fieldset>
        );
      })}
      <div className="flex flex-wrap items-center gap-4">
        <Button onClick={() => void submit()} aria-disabled={busy || sending}>
          {sending ? "送信中…" : "回答する"}
        </Button>
        {leaveButton}
      </div>
    </>
  );
}
