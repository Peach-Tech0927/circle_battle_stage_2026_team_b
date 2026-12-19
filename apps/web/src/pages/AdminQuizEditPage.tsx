import {
  type AdminQuiz,
  type QuizEditBody,
  adminQuizSchema,
  memberTaskDetailSchema,
  quizEditBodySchema,
} from "@app/shared";
import { type FormEvent, useCallback, useId, useRef, useState } from "react";
import { useParams } from "react-router";
import { client, RATE_LIMITED_MESSAGE, responseError } from "../api";
import { Button, ButtonLink } from "../components/Button";
import { FAILED_MESSAGE, INVALID_INPUT_MESSAGE, scrollBehavior } from "../components/FormField";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle, focusPageTitle } from "../components/PageTitle";
import {
  type QuizErrors,
  type QuizQuestionDraft,
  QuizQuestionsField,
  firstQuizErrorId,
  toQuizDrafts,
  toQuizErrors,
  toQuizInput,
} from "../components/QuizQuestionsField";
import { type Submit, SubmitResult } from "../components/SubmitResult";
import { isId } from "../ids";
import { useLoad } from "../useLoad";
import { NotFoundPage } from "./NotFoundPage";

// クイズの問題の編集（/admin/tasks/:taskId/quiz、#75 の PR 4）。運営が正解つきの問題を読み、全体を直して保存する。
// 保存は「読み込んだときの版（revision）のまま」なら通り、ほかの運営が先に保存していたら 409 edit_conflict になる。
// そのときは入力を残したまま理由を出し、読み直しのボタンを出す（押すまで入力は捨てない）。
// 問題の欄は作成画面と同じ QuizQuestionsField を使い、並べ替え（上へ・下へ）だけを足す。
// エラーと結果の出し方は作成画面（AdminTaskNewPage）と同じ部品（SubmitResult、toQuizErrors）。

/** 画面で入力欄に結び付ける項目。revision は欄がないので、そのエラーは「処理に失敗しました」に倒す */
type FieldName = "questions";

const CONFLICT_MESSAGE = "ほかの運営が先に編集しました。最新の問題を読み込み直してください。";

/** 読み込んだもの。タスク名は見出しに、タスクの ID は保存の送り先に使う（URL の値ではなく API の応答の ID を使う） */
type Loaded =
  | { found: true; task: { id: string; title: string }; quiz: AdminQuiz }
  | { found: false };

/**
 * 問題（正解つき）とタスク名を並べて読む。問題の API は問題だけを返すので、タスク名はタスクの詳細から取る。
 * どちらかが 404（タスクがない・クイズでない）なら「見つかりません」
 */
async function fetchQuiz(taskId: string): Promise<Loaded> {
  const [quizRes, taskRes] = await Promise.all([
    client.api.admin.tasks[":taskId"].quiz.$get({ param: { taskId } }),
    client.api.tasks[":taskId"].$get({ param: { taskId } }),
  ]);
  // 404 で絞ったあとは型の上で失敗の状態が残らないので、number に広げて見る
  const quizStatus: number = quizRes.status;
  const taskStatus: number = taskRes.status;
  if (quizStatus === 404 || taskStatus === 404) return { found: false };
  if (!quizRes.ok) throw responseError(quizStatus);
  if (!taskRes.ok) throw responseError(taskStatus);
  const task = memberTaskDetailSchema.parse(await taskRes.json());
  return {
    found: true,
    task: { id: task.id, title: task.title },
    quiz: adminQuizSchema.parse(await quizRes.json()),
  };
}

export function AdminQuizEditPage() {
  const { taskId = "" } = useParams();
  // ID の形でなければ、そのタスクはない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(taskId)) return <NotFoundPage />;
  // 別のタスクへ移ったときに、前の入力や結果を残さないよう作り直す
  return <QuizEdit key={taskId} taskId={taskId} />;
}

function QuizEdit({ taskId }: { taskId: string }) {
  const fetcher = useCallback(() => fetchQuiz(taskId), [taskId]);
  const { state, retry } = useLoad(fetcher);
  const data = state.status === "ok" && state.data.found ? state.data : null;

  if (state.status === "ok" && !state.data.found) return <NotFoundPage />;

  /** 最新の問題を読み直す。押したボタンは読み込み中の表示に替わって消えるので、先に見出しへフォーカスを移す */
  function reload() {
    focusPageTitle();
    retry();
  }

  // 見出しは読み込み中・失敗・読み込めたあとで同じ位置に置き、読み直しのあいだも作り直さない
  return (
    <>
      <div>
        <ButtonLink to="/admin/tasks" variant="text" size="sm" className="-ml-3">
          <span aria-hidden="true">←</span>
          タスクの管理へ戻る
        </ButtonLink>
      </div>

      <PageTitle title={data ? `クイズの問題を編集: ${data.task.title}` : "クイズの問題を編集"}>
        保存すると、挑戦中のメンバーには新しい問題が出ます。すでに合格したメンバーのポイントは変わりません。
      </PageTitle>

      {state.status === "loading" && <Loading />}
      {/* 401 なら、ほかの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError
          title="クイズの問題を読み込めませんでした"
          reason={state.reason}
          onRetry={retry}
        />
      )}
      {data && <QuizForm taskId={data.task.id} quiz={data.quiz} onReload={reload} />}
    </>
  );
}

/** 送信の状態。成功の表示に載せるものはない */
type QuizSubmit = Submit<FieldName>;

function QuizForm({
  taskId,
  quiz,
  onReload,
}: {
  /** 保存の送り先。読み込んだタスクの詳細の ID */
  taskId: string;
  quiz: AdminQuiz;
  onReload: () => void;
}) {
  const id = useId();
  const fieldId = `${id}-questions`;
  const [questions, setQuestions] = useState<QuizQuestionDraft[]>(() =>
    toQuizDrafts(quiz.questions),
  );
  /** 保存の基準にする版。保存に成功したら、返ってきた版に替えて続けて編集できるようにする */
  const [revision, setRevision] = useState(quiz.revision);
  /** 要約に出す 1 件（questions）。入力欄の下には quizErrors を出す */
  const [errors, setErrors] = useState<Partial<Record<FieldName, string>>>({});
  const [quizErrors, setQuizErrors] = useState<QuizErrors>({});
  const [submit, setSubmit] = useState<QuizSubmit>({ status: "idle" });
  /** ほかの運営が先に保存していた（409）。読み直しのボタンを出す */
  const [conflict, setConflict] = useState(false);
  /** 送信中か。state は次の描画まで変わらないので、同じ描画のうちに 2 回押されても止められるよう ref で持つ */
  const submittingRef = useRef(false);

  /** 直し始めた項目のエラーを消す。null なら全部（追加・削除・並べ替えで位置がずれたとき）。全部消えたら要約からも外す */
  function clearQuizErrors(keys: string[] | null) {
    const next = { ...quizErrors };
    for (const key of keys ?? Object.keys(next)) delete next[key];
    setQuizErrors(next);
    if (Object.keys(next).length === 0) setErrors({});
  }

  /** エラーの要約のリンクから、エラーのある最初の入力欄へフォーカスを移す */
  function jumpTo() {
    const target = document.getElementById(
      firstQuizErrorId(fieldId, questions, quizErrors) ?? fieldId,
    );
    target?.focus();
    target?.scrollIntoView?.({ block: "center", behavior: scrollBehavior() });
  }

  /**
   * 項目のエラーを出す。問題の欄に結び付く issue は入力欄ごとに分け、要約には最初の 1 件を並べる。
   * どの欄にも結び付かない issue（版など）があれば、直しようがないので「処理に失敗しました」にする
   */
  function showIssues(issues: readonly { path: readonly unknown[]; message: string }[]) {
    const first = issues.find((issue) => issue.path[0] === "questions");
    const hasOther = issues.some((issue) => issue.path[0] !== "questions");
    if (hasOther) console.error("入力欄に結び付かないエラーが返りました", issues);
    const fieldErrors = first ? { questions: first.message } : {};
    setErrors(fieldErrors);
    setQuizErrors(toQuizErrors(issues, ["questions"]));
    setSubmit({
      status: "error",
      message: hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE,
      items: first ? [{ name: "questions", message: first.message }] : [],
    });
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // 送信中にもう一度押されても、重ねて送らない
    if (submittingRef.current) return;

    const input: Record<keyof QuizEditBody, unknown> = {
      revision,
      ...toQuizInput(questions),
    };
    const parsed = quizEditBodySchema.safeParse(input);
    if (!parsed.success) {
      showIssues(parsed.error.issues);
      return;
    }

    // 送った時点の入力。応答を待つあいだに書き換えられたかどうかを見るために控える
    const sent = questions;
    submittingRef.current = true;
    setErrors({});
    setQuizErrors({});
    setSubmit({ status: "loading" });
    try {
      const res = await client.api.admin.tasks[":taskId"].quiz.$put({
        param: { taskId },
        json: parsed.data,
      });
      // 権限チェック（requireAdmin）が返す 401・403 などは、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 200) {
        const saved = adminQuizSchema.parse(await res.json());
        setRevision(saved.revision);
        setConflict(false);
        // 送ったあとに書き換えていなければ、保存された内容（前後の空白などを整えたもの）に替える。
        // key は使い回し、入力欄を作り直さない
        setQuestions((current) =>
          current === sent ? toQuizDrafts(saved.questions, current) : current,
        );
        setSubmit({ status: "ok" });
        return;
      }
      if (status === 400) {
        const body: unknown = await res.json();
        const issues =
          typeof body === "object" &&
          body !== null &&
          "issues" in body &&
          Array.isArray(body.issues)
            ? (body.issues as { path: unknown[]; message: string }[])
            : null;
        if (issues === null) throw new Error("API が 400 を返しました（issues なし）");
        showIssues(issues);
        return;
      }
      if (status === 409) {
        // 入力はそのまま残す。読み直すかどうかは、運営がボタンで決める
        setConflict(true);
        setSubmit({ status: "error", message: CONFLICT_MESSAGE });
        return;
      }
      if (status === 401) {
        setSubmit({ status: "unauthorized" });
        return;
      }
      if (status === 403) {
        setSubmit({ status: "error", message: "この操作は運営のみ利用できます" });
        return;
      }
      if (status === 404) {
        setSubmit({
          status: "error",
          message: "このクイズは見つかりませんでした。タスクが削除された可能性があります",
        });
        return;
      }
      // 操作が多すぎた（レート制限）。入力はそのまま残し、少し待ってから送り直してもらう
      if (status === 429) {
        setSubmit({ status: "error", message: RATE_LIMITED_MESSAGE });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (error) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error("クイズの問題の保存に失敗しました", error);
      setSubmit({ status: "error", message: FAILED_MESSAGE });
    } finally {
      submittingRef.current = false;
    }
  }

  const loading = submit.status === "loading";
  return (
    <>
      <SubmitResult
        submit={submit}
        errors={errors}
        onJump={jumpTo}
        successTitle="クイズの問題を保存しました"
        errorTitle="クイズの問題を保存できませんでした"
        successBody={() => <p>続けて編集することもできます。</p>}
      />
      {conflict && (
        <div className="flex flex-col items-start gap-2">
          <p className="text-sm text-ink-muted">
            読み込み直すと、いま入力している内容は最新の問題に置き換わります。
          </p>
          <Button variant="outline" onClick={onReload}>
            最新の問題を読み込み直す
          </Button>
        </div>
      )}

      <form
        noValidate
        onSubmit={onSubmit}
        className="flex w-full flex-col gap-6 rounded-3xl bg-white p-5 shadow-soft sm:p-7"
      >
        <QuizQuestionsField
          id={fieldId}
          questions={questions}
          errors={quizErrors}
          readOnly={loading}
          reorderable
          onChange={setQuestions}
          clearErrors={clearQuizErrors}
        />
        <div className="flex justify-end">
          <Button type="submit" aria-disabled={loading}>
            {loading ? "保存中…" : "保存する"}
          </Button>
        </div>
      </form>
    </>
  );
}
