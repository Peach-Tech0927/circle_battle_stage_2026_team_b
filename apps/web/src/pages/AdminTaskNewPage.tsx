import {
  CREATABLE_SUBMISSION_METHODS,
  CREATABLE_TASK_TYPES,
  type CreatableSubmissionMethod,
  type CreatableTaskType,
  type CreateTaskInput,
  SUBMISSION_METHOD_LABELS,
  type MemberTaskDetail,
  TASK_DESCRIPTION_MAX,
  TASK_TITLE_MAX,
  TASK_TYPE_LABELS,
  type Task,
  type UpdateTaskInput,
  closesAtPastIssues,
  createTaskSchema,
  memberTaskDetailSchema,
  taskSchema,
} from "@app/shared";
import { type FormEvent, type ReactNode, useCallback, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";
import { client, RATE_LIMITED_MESSAGE, responseError } from "../api";
import { Button, ButtonLink, focusRing } from "../components/Button";
import { borderFor, inputClass } from "../components/formStyles";
import { LeaveGuard } from "../components/LeaveGuard";
import {
  FAILED_MESSAGE,
  Field,
  INVALID_INPUT_MESSAGE,
  RequirementMark,
  describedBy,
  scrollBehavior,
  toFieldErrors,
} from "../components/FormField";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import {
  type QuizErrors,
  type QuizQuestionDraft,
  QuizQuestionsField,
  emptyQuestion,
  firstQuizErrorId,
  toQuizErrors,
  toQuizInput,
} from "../components/QuizQuestionsField";
import { RemainingCount } from "../components/RemainingCount";
import { type Submit, SubmitResult } from "../components/SubmitResult";
import { TextLink } from "../components/TextLink";
import { isId } from "../ids";
import { useLoad } from "../useLoad";

// 運営がタスクを新しく作るページ（/admin/tasks/new）と、直すページ（/admin/tasks/:taskId/edit、#78）。
// 入力の決まりは API と同じ createTaskSchema で先に確かめ、API が返したエラーも同じ形で項目の下に出す。
// 直すときは、変えた項目だけを送る（PATCH は部分更新。開いているあいだにほかの運営が変えた、別の項目を上書きしないため）。
// 募集の終了・再開と削除は、参加者の画面（AdminParticipantsPage）から行う。

/** 画面に入力欄がある項目。status は欄がなく、いつも "open" を送る */
type FieldName = Exclude<keyof CreateTaskInput, "status">;
// createTaskSchema は refine 付きで omit を使えないので、項目名の一覧から status を外す
const fieldNames = new Set<string>(
  Object.keys(createTaskSchema.shape).filter((key) => key !== "status"),
);

/** 入力欄の中身。input の値はすべて文字列なので、送る直前に数値や日時に直す */
type FormValues = {
  /** 種類。空から始め、選ばずに投稿すると必須のエラーを出す */
  type: CreatableTaskType | "";
  /** 提出のしかた（#75）。成長タスクのときだけ欄を出す。ほかの種類では、選んでいた値に関係なく discord を送る */
  submissionMethod: CreatableSubmissionMethod;
  /** クイズの問題（#75）。提出のしかたがクイズのときだけ欄を出して送る。ほかの方式に変えても、入力は隠すだけで消さない */
  quizQuestions: QuizQuestionDraft[];
  title: string;
  description: string;
  rewardPoints: string;
  /** 定員の「あり / なし」。「なし」なら capacity の中身に関係なく null を送る */
  hasCapacity: boolean;
  capacity: string;
  /** 締め切りの「あり / なし」。「なし」なら closesAt の中身に関係なく null を送る */
  hasClosesAt: boolean;
  /** <input type="datetime-local"> の値（日本時間。例: 2026-12-31T18:00） */
  closesAt: string;
};

const emptyValues: FormValues = {
  type: "",
  submissionMethod: "discord",
  quizQuestions: [emptyQuestion()],
  title: "",
  description: "",
  rewardPoints: "",
  hasCapacity: false,
  capacity: "",
  hasClosesAt: false,
  closesAt: "",
};

type FieldErrors = Partial<Record<FieldName, string>>;

/** 入力欄の中身の名前から、エラーを出す項目の名前を引く（「あり / なし」は、その入力欄のエラーとして扱う） */
function fieldOf(name: keyof FormValues): FieldName {
  if (name === "hasCapacity") return "capacity";
  if (name === "hasClosesAt") return "closesAt";
  if (name === "quizQuestions") return "quiz";
  return name;
}

/** 一緒に扱う入力欄のまとまり。「あり / なし」とその入力欄は、片方だけを空に戻さない */
const fieldGroups: (keyof FormValues)[][] = [
  // 種類が変わっても定員・締め切りの入力は隠すだけで消さないので、別のまとまりにする。
  // 提出のしかたとクイズの問題は種類と一緒に空に戻す（種類が空に戻ったあとに、隠れた方式や問題だけが残らないように）
  ["type", "submissionMethod", "quizQuestions"],
  ["title"],
  ["description"],
  ["rewardPoints"],
  ["hasCapacity", "capacity"],
  ["hasClosesAt", "closesAt"],
];

/**
 * 送信に成功したあとのフォーム。送った時点から変わっていないまとまりだけを settled の値に替え、
 * 応答を待つあいだに書き換えられたまとまりは残す。settled は、作るときは空、直すときは保存された内容。
 * （作るときに送信済みの内容がフォームに丸ごと残ると、もう一度「投稿」を押したときに同じタスクができるため）
 */
function settleSent(current: FormValues, sent: FormValues, settled: FormValues): FormValues {
  const next = { ...current };
  // 成長タスクとして送ったときは定員・締め切りを null で送っており、入力欄の値は送っていないので残す
  const unsent: (keyof FormValues)[] =
    sent.type === "growth" ? ["hasCapacity", "capacity", "hasClosesAt", "closesAt"] : [];
  for (const group of fieldGroups) {
    if (group.some((key) => unsent.includes(key))) continue;
    if (group.every((key) => current[key] === sent[key])) {
      for (const key of group) Object.assign(next, { [key]: settled[key] });
    }
  }
  return next;
}

/** 送信の状態。成功したら、作った（直した）タスクの名前と ID を持つ */
type TaskSubmit = Submit<FieldName, { title: string; taskId: string }>;

/** 画面での項目の並び順。エラーの要約もこの順に並べる */
const fieldOrder: FieldName[] = [
  "type",
  "submissionMethod",
  "quiz",
  "title",
  "rewardPoints",
  "closesAt",
  "capacity",
  "description",
];

/** 全角数字を半角にする（type="text" の欄なので、全角のまま入ることがある） */
function toHalfWidthDigits(value: string): string {
  return value.replace(/[０-９]/g, (digit) => String.fromCharCode(digit.charCodeAt(0) - 0xfee0));
}

/** 整数の文字列（数字だけ）か。1e3・小数・符号付きは Number() では数値になるが、ここでは断る */
function isIntegerText(value: string): boolean {
  return /^\d+$/.test(toHalfWidthDigits(value.trim()));
}

/** 空欄は undefined、整数の文字列は数値、それ以外は NaN にする（undefined と NaN はスキーマのエラーになる） */
function toInteger(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  return isIntegerText(value) ? Number(toHalfWidthDigits(value.trim())) : Number.NaN;
}

const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 日本時間の入力値を、UTC のミリ秒付き ISO 8601 にする。端末のタイムゾーンには左右されない */
function jstToUtcIso(value: string): string | undefined {
  const date = new Date(`${value}+09:00`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

/**
 * 締め切り日時の欄の min（日本時間の「次の 1 分」。例: 2026-12-19T12:31）。
 * 締め切りはいまより後だけなので、いまの分ちょうどは選べない。
 * toISOString().slice(0, 16) は UTC になって 9 時間ずれるので、9 時間足してから切り出す
 */
function minClosesAtValue(now: number): string {
  const nextMinute = Math.floor(now / 60_000) * 60_000 + 60_000;
  return new Date(nextMinute + JST_OFFSET_MS).toISOString().slice(0, 16);
}

/** UTC の日時を、datetime-local に入れる日本時間の値（分まで）にする。jstToUtcIso の逆 */
function utcIsoToJst(value: string): string {
  return new Date(Date.parse(value) + JST_OFFSET_MS).toISOString().slice(0, 16);
}

/** 保存されているタスクを、入力欄の値にする */
function valuesOf(
  task: Pick<Task, "type" | "title" | "description" | "rewardPoints" | "capacity" | "closesAt">,
): FormValues {
  return {
    // 種類は編集できず、送りもしない。定員・締め切りの欄を出すかどうか（成長タスクか）だけに使う
    type: task.type === "growth" ? "growth" : "contribution",
    title: task.title,
    description: task.description,
    rewardPoints: String(task.rewardPoints),
    hasCapacity: task.capacity !== null,
    capacity: task.capacity === null ? "" : String(task.capacity),
    hasClosesAt: task.closesAt !== null,
    closesAt: task.closesAt === null ? "" : utcIsoToJst(task.closesAt),
    // 提出のしかたは編集できず、送りもしない（表示は読み込んだタスクの値を出す）。クイズの問題は、別の画面（/admin/tasks/:taskId/quiz）で編集する。
    // 入力の確認（作成と同じスキーマ）で引っかからないよう、ここでは既定の値にしておく
    submissionMethod: "discord",
    quizQuestions: [emptyQuestion()],
  };
}

/**
 * 編集で送る本文。保存した内容（baseline）から変わった項目だけを、確かめて整えた値（parsed）から取り出す。
 * 比べるのは入力欄の値にする。欄は分までなので、秒まである締め切りを API の値で比べると、触っていなくても変わったことになるため
 */
function changedInput(
  values: FormValues,
  baseline: FormValues,
  parsed: CreateTaskInput,
): UpdateTaskInput {
  const changes: UpdateTaskInput = {};
  if (values.title !== baseline.title) changes.title = parsed.title;
  if (values.description !== baseline.description) changes.description = parsed.description;
  if (values.rewardPoints !== baseline.rewardPoints) changes.rewardPoints = parsed.rewardPoints;
  // 「なし」のときは、隠れた欄に残った入力を比べない
  const capacityOf = (v: FormValues) => (v.hasCapacity ? v.capacity : null);
  const closesAtOf = (v: FormValues) => (v.hasClosesAt ? v.closesAt : null);
  if (capacityOf(values) !== capacityOf(baseline)) changes.capacity = parsed.capacity;
  if (closesAtOf(values) !== closesAtOf(baseline)) changes.closesAt = parsed.closesAt;
  return changes;
}

/** 入力欄の値を、API に送る形に直す */
function toInput(values: FormValues): Record<keyof CreateTaskInput, unknown> {
  // 成長タスクは常時解放なので、隠れた定員・締め切りの入力が残っていても送らない
  const limited = values.type !== "growth";
  // クイズの問題は、成長タスクでクイズを選んでいるときだけ送る（隠れた問題の入力は送らない）
  const quiz = values.type === "growth" && values.submissionMethod === "quiz";
  return {
    // 未選択は undefined にして、スキーマの必須のエラーにする
    type: values.type === "" ? undefined : values.type,
    // 種類を成長タスクから変えたときに、隠れた方式の選択が残っていても送らない
    submissionMethod: values.type === "growth" ? values.submissionMethod : "discord",
    title: values.title,
    description: values.description,
    rewardPoints: toInteger(values.rewardPoints),
    // 予約して公開する機能はないので、作った時点で募集中にする（編集では送らない）
    status: "open",
    capacity: limited && values.hasCapacity ? toInteger(values.capacity) : null,
    closesAt: limited && values.hasClosesAt ? jstToUtcIso(values.closesAt) : null,
    quiz: quiz ? toQuizInput(values.quizQuestions) : undefined,
  };
}

/** 横に並べるラジオボタン。「なし / あり」と種類の選択で同じ見た目にする */
function RadioOptions<T>({
  name,
  firstId,
  options,
  selected,
  onSelect,
  invalid,
}: {
  name: string;
  /** 最初の選択肢に付ける id。エラーの要約のリンクから、ここへフォーカスを移す */
  firstId?: string;
  options: readonly { value: T; label: string }[];
  /** 選ばれている値。まだ何も選んでいなければ undefined */
  selected: T | undefined;
  onSelect: (value: T) => void;
  invalid?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      {options.map((option, index) => (
        <label key={option.label} className="flex min-h-11 cursor-pointer items-center gap-2">
          <input
            id={index === 0 ? firstId : undefined}
            type="radio"
            name={name}
            checked={selected === option.value}
            onChange={() => onSelect(option.value)}
            aria-invalid={invalid || undefined}
            className={`size-5 accent-pink-700 ${focusRing}`}
          />
          {option.label}
        </label>
      ))}
    </div>
  );
}

const enabledOptions = [
  { value: false, label: "なし" },
  { value: true, label: "あり" },
] as const;

const typeOptions = CREATABLE_TASK_TYPES.map((value) => ({
  value,
  label: TASK_TYPE_LABELS[value],
}));

/** 種類を選ぶ枠。必須で、成長タスクを選んだときは定員・締め切りがない理由を添える */
function TypeField({
  id,
  value,
  error,
  onSelect,
}: {
  id: string;
  value: FormValues["type"];
  error?: string;
  onSelect: (value: CreatableTaskType) => void;
}) {
  const hint = value === "growth";
  return (
    // 補足とエラーはまとまり全体に結び付け、ラジオボタンに移ったときにも読み上げられるようにする
    <fieldset
      className="flex w-full flex-col gap-2"
      aria-describedby={describedBy(id, hint, error)["aria-describedby"]}
    >
      <legend className="font-bold text-ink">
        種類
        <RequirementMark required />
      </legend>
      <RadioOptions
        name={`${id}-type`}
        firstId={id}
        options={typeOptions}
        selected={value === "" ? undefined : value}
        onSelect={onSelect}
        invalid={Boolean(error)}
      />
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          成長タスクは常時解放なので、定員と締め切りはありません
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold text-red-700">
          ＊{error}
        </p>
      )}
    </fieldset>
  );
}

const submissionMethodOptions = CREATABLE_SUBMISSION_METHODS.map((value) => ({
  value,
  label: SUBMISSION_METHOD_LABELS[value],
}));

/** 選んだ提出のしかたの説明 */
const submissionMethodHints: Record<CreatableSubmissionMethod, string> = {
  discord: "メンバーは成果を Discord で提出し、「判定をお願いする」を押します。",
  site: "メンバーはこのサイトで、提出する内容（Markdown のテキスト）を書いて送ります。",
  quiz: "メンバーは選択式の問題に答え、全問正解すると自動で完了になります。",
};

/** 提出のしかたを選ぶ枠（#75）。成長タスクのときだけ出す。作成後は変えられないことを添える */
function SubmissionMethodField({
  id,
  value,
  error,
  onSelect,
}: {
  id: string;
  value: CreatableSubmissionMethod;
  error?: string;
  onSelect: (value: CreatableSubmissionMethod) => void;
}) {
  return (
    <fieldset
      className="flex w-full flex-col gap-2"
      aria-describedby={describedBy(id, true, error)["aria-describedby"]}
    >
      <legend className="font-bold text-ink">
        提出のしかた
        <RequirementMark required />
      </legend>
      <RadioOptions
        name={`${id}-method`}
        firstId={id}
        options={submissionMethodOptions}
        selected={value}
        onSelect={onSelect}
        invalid={Boolean(error)}
      />
      <p id={`${id}-hint`} className="text-sm text-ink-muted">
        {submissionMethodHints[value]}作成後は変えられません。
      </p>
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold text-red-700">
          ＊{error}
        </p>
      )}
    </fieldset>
  );
}

/** 「なし / あり」を選び、「あり」のときだけ入力欄を出す枠 */
function OptionalField({
  id,
  label,
  hint,
  error,
  enabled,
  onToggle,
  children,
}: {
  id: string;
  label: string;
  hint: string;
  error?: string;
  enabled: boolean;
  onToggle: (enabled: boolean) => void;
  children: ReactNode;
}) {
  return (
    <fieldset className="flex w-full flex-col gap-2">
      <legend className="font-bold text-ink">
        {label}
        <RequirementMark />
      </legend>
      <RadioOptions<boolean>
        name={`${id}-enabled`}
        options={enabledOptions}
        selected={enabled}
        onSelect={onToggle}
      />
      {enabled && (
        <>
          <p id={`${id}-hint`} className="text-sm text-ink-muted">
            {hint}
          </p>
          {children}
          {error && (
            <p id={`${id}-error`} className="text-sm font-bold text-red-700">
              ＊{error}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

/** 保存していない入力があるか。ほかのページへ移って消える前に確かめるかどうかに使う */
function isDirty(values: FormValues, baseline: FormValues): boolean {
  return (Object.keys(baseline) as (keyof FormValues)[]).some(
    (key) => values[key] !== baseline[key],
  );
}

const participantsPath = (taskId: string) =>
  `/admin/tasks/${encodeURIComponent(taskId)}/participants`;

export function AdminTaskNewPage() {
  return <TaskForm mode={{ kind: "new" }} />;
}

export function AdminTaskEditPage() {
  const { taskId = "" } = useParams();
  // ID の形でなければ、そのタスクはない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(taskId)) return <TaskNotFound />;
  // 別のタスクの編集へ移ったら、読み込みも入力も最初からやり直す
  return <EditTask key={taskId} taskId={taskId} />;
}

function TaskNotFound() {
  return (
    <>
      <PageTitle title="タスクが見つかりません">
        削除されたか、URL が間違っている可能性があります。
      </PageTitle>
      <div>
        <ButtonLink to="/admin/tasks" variant="outline">
          タスクの一覧へ戻る
        </ButtonLink>
      </div>
    </>
  );
}

type LoadedTask = { found: true; task: MemberTaskDetail } | { found: false };

/** 直す前に、いまの内容を読み込む。運営向けの詳細の API はないので、メンバー向けの詳細を使う */
function EditTask({ taskId }: { taskId: string }) {
  const loadTask = useCallback(async (): Promise<LoadedTask> => {
    const res = await client.api.tasks[":taskId"].$get({ param: { taskId } });
    if (res.ok) return { found: true, task: memberTaskDetailSchema.parse(await res.json()) };
    const status: number = res.status;
    if (status === 404) return { found: false };
    throw responseError(status);
  }, [taskId]);
  const { state, retry } = useLoad(loadTask);

  if (state.status === "loading") {
    return (
      <>
        <PageTitle title="タスクを編集" />
        <Loading />
      </>
    );
  }
  if (state.status === "error") {
    return (
      <>
        <PageTitle title="タスクを編集" />
        <LoadError title="タスクを読み込めませんでした" reason={state.reason} onRetry={retry} />
      </>
    );
  }
  if (!state.data.found) return <TaskNotFound />;
  return <TaskForm mode={{ kind: "edit", task: state.data.task }} />;
}

/** 作るか、直すか。直すときは、読み込んだタスクを持つ */
type Mode = { kind: "new" } | { kind: "edit"; task: MemberTaskDetail };

function TaskForm({ mode }: { mode: Mode }) {
  const id = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const editing = mode.kind === "edit";
  /** 変わったかどうかを決める基準。作るときは空、直すときは保存されている内容 */
  const [baseline, setBaseline] = useState<FormValues>(() =>
    mode.kind === "edit" ? valuesOf(mode.task) : emptyValues,
  );
  const [values, setValues] = useState<FormValues>(baseline);
  const [errors, setErrors] = useState<FieldErrors>({});
  /** クイズの問題（#75）の、項目ごとのエラー。errors.quiz は要約に出す 1 件で、入力欄の下にはこちらを出す */
  const [quizErrors, setQuizErrors] = useState<QuizErrors>({});
  const [submit, setSubmit] = useState<TaskSubmit>({ status: "idle" });
  /** 送信中か。state は次の描画まで変わらないので、同じ描画のうちに 2 回押されても止められるよう ref で持つ */
  const submittingRef = useRef(false);
  /**
   * 締め切り日時の欄の min。いまの時刻で決まり、描画中には時刻を読めないので、
   * 「あり」を選んだときと欄にフォーカスしたときに決め直す
   */
  const [closesAtMin, setClosesAtMin] = useState<string>();
  const refreshClosesAtMin = () => setClosesAtMin(minClosesAtValue(Date.now()));

  const f = (name: FieldName) => `${id}-${name}`;

  function update<K extends keyof FormValues>(name: K, value: FormValues[K]) {
    setValues((prev) => ({ ...prev, [name]: value }));
    // 直しはじめた項目のエラーは消す。問題の入力は項目ごとに消す（clearQuizErrors）ので、要約の 1 件は残す
    if (name !== "quizQuestions") setErrors((prev) => ({ ...prev, [fieldOf(name)]: undefined }));
  }

  function selectType(type: CreatableTaskType) {
    update("type", type);
    // 隠れる・現れる定員と締め切り・提出のしかた・問題の欄に、前のエラーを残さない
    setErrors((prev) => ({
      ...prev,
      capacity: undefined,
      closesAt: undefined,
      submissionMethod: undefined,
      quiz: undefined,
    }));
    setQuizErrors({});
  }

  function selectMethod(method: CreatableSubmissionMethod) {
    update("submissionMethod", method);
    // 隠れる・現れる問題の欄に、前のエラーを残さない
    setErrors((prev) => ({ ...prev, quiz: undefined }));
    setQuizErrors({});
  }

  /** 問題の入力で直し始めた項目のエラーを消す。null なら全部（追加・削除で位置がずれたとき）。全部消えたら要約からも外す */
  function clearQuizErrors(keys: string[] | null) {
    const next = { ...quizErrors };
    for (const key of keys ?? Object.keys(next)) delete next[key];
    setQuizErrors(next);
    if (Object.keys(next).length === 0) setErrors((prev) => ({ ...prev, quiz: undefined }));
  }

  function leave() {
    // URL を直接開いたときは戻る先がないので、作るときは運営画面のホーム、直すときはそのタスクの参加者の画面へ移る
    if (location.key === "default")
      navigate(mode.kind === "edit" ? participantsPath(mode.task.id) : "/admin");
    else navigate(-1);
  }

  /** エラーの要約のリンクから、その項目の入力欄（種類は最初の選択肢）へフォーカスを移す */
  function jumpTo(name: FieldName) {
    // 問題は、エラーのある最初の入力欄へ移る
    const target = document.getElementById(
      name === "quiz"
        ? (firstQuizErrorId(f("quiz"), values.quizQuestions, quizErrors) ?? f(name))
        : f(name),
    );
    target?.focus();
    target?.scrollIntoView?.({ block: "center", behavior: scrollBehavior() });
  }

  /**
   * 失敗の表示を出す。項目ごとのエラーは、画面の並び順で要約にも並べる。
   * 問題（quiz）のエラーは入力欄ごとに分けて出し、要約には最初の 1 件だけを並べる
   */
  function showErrors(
    fieldErrors: FieldErrors,
    message: string,
    issues: readonly { path: readonly unknown[]; message: string }[] = [],
  ) {
    setErrors(fieldErrors);
    setQuizErrors(toQuizErrors(issues, ["quiz", "questions"]));
    const items = fieldOrder.flatMap((name) => {
      const error = fieldErrors[name];
      return error ? [{ name, message: error }] : [];
    });
    setSubmit({ status: "error", message, items });
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // 送信中にもう一度押されても、重ねて送らない
    if (submittingRef.current) return;

    const input = toInput(values);
    const parsed = createTaskSchema.safeParse(input);
    // 締め切りがいまより後かは、いまの時刻で決まるのでスキーマとは別に確かめる（API も同じ関数で確かめる）。
    // 編集では、過去にして「その場で締め切る」ことを許す
    const pastIssues = editing ? [] : closesAtPastIssues(input, new Date());
    if (!parsed.success || pastIssues.length > 0) {
      const { errors: fieldErrors, hasOther } = toFieldErrors<FieldName>(
        [...(parsed.success ? [] : parsed.error.issues), ...pastIssues],
        fieldNames,
      );
      // 数字以外（1e3・小数・符号付きなど）は、整数で入れてほしいことが伝わる文にする
      if (values.rewardPoints.trim() !== "" && !isIntegerText(values.rewardPoints)) {
        fieldErrors.rewardPoints = "ポイントは整数で入力してください";
      }
      // 「あり」なのに空欄（または入力の途中）のときは、何をすればよいかが伝わる文にする
      // 成長タスクでは欄を隠しているので、隠れた欄にエラーを残さない
      const limited = values.type !== "growth";
      if (limited && values.hasCapacity && values.capacity.trim() === "") {
        fieldErrors.capacity = "定員を整数で入力してください";
      } else if (limited && values.hasCapacity && !isIntegerText(values.capacity)) {
        fieldErrors.capacity = "定員は整数で入力してください";
      }
      if (limited && values.hasClosesAt && values.closesAt === "") {
        fieldErrors.closesAt = "締め切りの日付と時刻を入力してください";
      }
      showErrors(
        fieldErrors,
        hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE,
        parsed.success ? [] : parsed.error.issues,
      );
      return;
    }

    // 送った時点の入力。応答を待つあいだに書き換えられたかどうかを見るために控える
    const sent = values;
    const changes = changedInput(values, baseline, parsed.data);
    setErrors({});
    setQuizErrors({});
    // 何も変えていなければ送らない（API も空の本文を断る）
    if (editing && Object.keys(changes).length === 0) {
      setSubmit({ status: "error", message: "変更した項目がありません" });
      return;
    }
    submittingRef.current = true;
    setSubmit({ status: "loading" });
    try {
      const res =
        mode.kind === "edit"
          ? await client.api.admin.tasks[":taskId"].$patch({
              param: { taskId: mode.task.id },
              json: changes,
            })
          : await client.api.admin.tasks.$post({ json: parsed.data });
      if (res.status === 201) {
        const task = await res.json();
        setValues((current) => settleSent(current, sent, emptyValues));
        setSubmit({ status: "ok", title: task.title, taskId: task.id });
        return;
      }
      if (res.status === 200) {
        const task = taskSchema.parse(await res.json());
        // 保存された内容（前後の空白などを整えたもの）を、次に変わったかどうかを決める基準にする
        const saved = valuesOf(task);
        setBaseline(saved);
        setValues((current) => settleSent(current, sent, saved));
        setSubmit({ status: "ok", title: task.title, taskId: task.id });
        return;
      }
      if (res.status === 400) {
        const body = await res.json();
        if (!("issues" in body)) throw new Error("API が 400 を返しました（issues なし）");
        const { errors: fieldErrors, hasOther } = toFieldErrors<FieldName>(body.issues, fieldNames);
        if (hasOther) console.error("入力欄に結び付かないエラーが返りました", body.issues);
        showErrors(fieldErrors, hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE, body.issues);
        return;
      }
      // 権限チェック（requireAdmin）が返す 403 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 401) {
        setSubmit({ status: "unauthorized" });
        return;
      }
      if (status === 403) {
        setSubmit({ status: "error", message: "この操作は運営のみ利用できます" });
        return;
      }
      // 操作が多すぎた（レート制限）。入力はそのまま残し、少し待ってから送り直してもらう
      if (status === 429) {
        setSubmit({ status: "error", message: RATE_LIMITED_MESSAGE });
        return;
      }
      if (status === 404) {
        setSubmit({
          status: "error",
          message: "このタスクは見つかりませんでした。削除された可能性があります",
        });
        return;
      }
      // ほかの編集と同時に書き込んだ。何も変わっていないので、もう一度送れば保存できることが多い
      if (status === 409) {
        setSubmit({
          status: "error",
          message: "ほかの運営が同時に編集しました。もう一度「保存」を押してください",
        });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error(editing ? "タスクの更新に失敗しました" : "タスクの作成に失敗しました", e);
      setSubmit({ status: "error", message: FAILED_MESSAGE });
    } finally {
      submittingRef.current = false;
    }
  }

  const loading = submit.status === "loading";
  return (
    <>
      <div>
        <Button variant="text" size="sm" onClick={leave} className="-ml-3">
          <span aria-hidden="true">←</span>
          戻る
        </Button>
      </div>
      {/* 入力の途中なら、「戻る」でもナビのリンクでも、移る前に確かめる。alert / confirm は使わず、ページの中に出す */}
      <LeaveGuard dirty={isDirty(values, baseline)} />

      {editing ? (
        <PageTitle title="タスクを編集">
          保存すると、メンバーの画面にすぐ反映されます。承認済みのポイントと獲得履歴は変わりません。
        </PageTitle>
      ) : (
        <PageTitle title="タスクを作成">メンバーが取り組むタスクを新しく作ります。</PageTitle>
      )}

      <SubmitResult
        submit={submit}
        errors={errors}
        onJump={jumpTo}
        successTitle={editing ? "タスクを更新しました" : "タスクを作成しました"}
        errorTitle={editing ? "タスクを更新できませんでした" : "タスクを作成できませんでした"}
        successBody={(ok) =>
          editing ? (
            <p>
              「{ok.title}」を更新しました。
              <TextLink to={`/tasks/${encodeURIComponent(ok.taskId)}`}>タスクを見る</TextLink>
            </p>
          ) : (
            <>
              <p>
                「{ok.title}」を作成しました。
                <TextLink to={`/tasks/${encodeURIComponent(ok.taskId)}`}>
                  作成したタスクを見る
                </TextLink>
              </p>
              <p>続けて別のタスクを作ることもできます。</p>
            </>
          )
        }
      />

      <form
        noValidate
        onSubmit={onSubmit}
        className="flex w-full flex-col gap-6 rounded-3xl bg-white p-5 shadow-soft sm:p-7"
      >
        {/* 種類によって出す欄が変わるので、いちばん上に置く */}
        {mode.kind === "edit" ? (
          <div className="flex w-full flex-col gap-2">
            <p className="font-bold text-ink">種類</p>
            <p>{TASK_TYPE_LABELS[mode.task.type]}</p>
            <p className="text-sm text-ink-muted">種類は、作ったあとから変えられません</p>
          </div>
        ) : (
          <TypeField id={f("type")} value={values.type} error={errors.type} onSelect={selectType} />
        )}

        {mode.kind === "edit" && mode.task.type === "growth" && (
          <div className="flex w-full flex-col gap-2">
            <p className="font-bold text-ink">提出のしかた</p>
            <p>{SUBMISSION_METHOD_LABELS[mode.task.submissionMethod]}</p>
            <p className="text-sm text-ink-muted">
              提出のしかたは、作ったあとから変えられません
              {mode.task.submissionMethod === "quiz" && (
                <>
                  。クイズの問題は、
                  <TextLink to={`/admin/tasks/${encodeURIComponent(mode.task.id)}/quiz`}>
                    問題を編集
                  </TextLink>
                  から変えられます
                </>
              )}
            </p>
          </div>
        )}
        {mode.kind === "new" && values.type === "growth" && (
          <SubmissionMethodField
            id={f("submissionMethod")}
            value={values.submissionMethod}
            error={errors.submissionMethod}
            onSelect={selectMethod}
          />
        )}

        {/* クイズを選んだら、すぐ下に問題の入力を出す（#75） */}
        {values.type === "growth" && values.submissionMethod === "quiz" && (
          <QuizQuestionsField
            id={f("quiz")}
            questions={values.quizQuestions}
            errors={quizErrors}
            readOnly={submit.status === "loading"}
            onChange={(questions) => update("quizQuestions", questions)}
            clearErrors={clearQuizErrors}
          />
        )}

        <Field
          id={f("title")}
          label="タイトル"
          required
          hint={`${TASK_TITLE_MAX}文字以内`}
          error={errors.title}
          count={<RemainingCount id={f("title")} value={values.title} max={TASK_TITLE_MAX} />}
        >
          <input
            id={f("title")}
            type="text"
            value={values.title}
            onChange={(e) => update("title", e.target.value)}
            className={`${inputClass} ${borderFor(errors.title)}`}
            {...describedBy(f("title"), true, errors.title, true)}
          />
        </Field>

        <Field
          id={f("rewardPoints")}
          label="ポイント"
          required
          hint={
            editing
              ? "1〜10000 の整数。変えたあとに承認する分から、新しいポイントになります"
              : "1〜10000 の整数"
          }
          error={errors.rewardPoints}
        >
          {/* type="number" はホイールで値が変わり、1e3 なども入るので、文字の欄にして数字のキーボードを出す */}
          <input
            id={f("rewardPoints")}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={values.rewardPoints}
            onChange={(e) => update("rewardPoints", e.target.value)}
            className={`${inputClass} max-w-48 ${borderFor(errors.rewardPoints)}`}
            {...describedBy(f("rewardPoints"), true, errors.rewardPoints)}
          />
        </Field>

        {values.type !== "growth" && (
          <>
            <OptionalField
              id={f("closesAt")}
              label="締め切り日時"
              hint={
                editing
                  ? "日本時間で入力してください。過去の日時にすると、その場で締め切ります"
                  : "日本時間で入力してください"
              }
              error={errors.closesAt}
              enabled={values.hasClosesAt}
              onToggle={(enabled) => {
                update("hasClosesAt", enabled);
                if (enabled) refreshClosesAtMin();
              }}
            >
              <input
                id={f("closesAt")}
                aria-label="締め切り日時"
                type="datetime-local"
                // フォームは noValidate なので、min は選べる日時を狭める補助。いまより後かは投稿時に確かめる
                // 編集では過去にもできるので付けない
                min={editing ? undefined : closesAtMin}
                onFocus={refreshClosesAtMin}
                max="9999-12-31T23:59"
                value={values.closesAt}
                onChange={(e) => update("closesAt", e.target.value)}
                className={`${inputClass} max-w-72 ${borderFor(errors.closesAt)}`}
                {...describedBy(f("closesAt"), true, errors.closesAt)}
              />
            </OptionalField>

            <OptionalField
              id={f("capacity")}
              label="定員"
              hint={
                mode.kind === "edit"
                  ? `1〜500 の整数。いまの参加人数（${mode.task.participantCount} 人）より少なくしても、参加している人は外れません`
                  : "1〜500 の整数"
              }
              error={errors.capacity}
              enabled={values.hasCapacity}
              onToggle={(enabled) => update("hasCapacity", enabled)}
            >
              <input
                id={f("capacity")}
                aria-label="定員"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                value={values.capacity}
                onChange={(e) => update("capacity", e.target.value)}
                className={`${inputClass} max-w-48 ${borderFor(errors.capacity)}`}
                {...describedBy(f("capacity"), true, errors.capacity)}
              />
            </OptionalField>
          </>
        )}

        <Field
          id={f("description")}
          label="説明"
          required
          hint={`${TASK_DESCRIPTION_MAX}文字以内`}
          error={errors.description}
          count={
            <RemainingCount
              id={f("description")}
              value={values.description}
              max={TASK_DESCRIPTION_MAX}
            />
          }
        >
          <textarea
            id={f("description")}
            rows={6}
            value={values.description}
            onChange={(e) => update("description", e.target.value)}
            className={`${inputClass} ${borderFor(errors.description)}`}
            {...describedBy(f("description"), true, errors.description, true)}
          />
        </Field>

        <div className="flex justify-end">
          <Button type="submit" aria-disabled={loading}>
            {editing ? (loading ? "保存中…" : "保存") : loading ? "投稿中…" : "投稿"}
          </Button>
        </div>
      </form>
    </>
  );
}
