import {
  type AdminRelease,
  type AdminReturn,
  type MemberTask,
  type MemberTaskDetail,
  SUBMISSION_BODY_MAX,
  SUBMISSION_METHOD_LABELS,
  TASK_TYPE_LABELS,
  memberTaskDetailSchema,
  submissionBodySchema,
} from "@app/shared";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useParams } from "react-router";
import { client, failureOf, type LoadFailure, RATE_LIMITED_MESSAGE, responseError } from "../api";
import { useMe } from "../auth";
import { ActionResult, type ActionResultValue } from "../components/ActionResult";
import { Badge } from "../components/Badge";
import { Button, ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { ConfirmAction } from "../components/ConfirmAction";
import { Field, describedBy } from "../components/FormField";
import { borderFor, inputClass } from "../components/formStyles";
import { LoadError, Loading } from "../components/LoadState";
import { LazyMarkdown } from "../components/LazyMarkdown";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";
import { Points } from "../components/Points";
import { RemainingCount } from "../components/RemainingCount";
import { type ImageSelection, SubmissionImagePicker } from "../components/SubmissionImagePicker";
import { SubmissionImages } from "../components/SubmissionImages";
import { TextLink } from "../components/TextLink";
import { formatMonthDay } from "../format";
import { isId } from "../ids";
import { QuizPanel } from "./QuizPanel";
import {
  closesAtLabel,
  type ConflictBody,
  conflictMessage,
  joinLabel,
  myStatusLabel,
  myStatusTone,
  participantLabel,
  recruitmentLabel,
  recruitmentTone,
} from "../taskDisplay";

// タスク詳細（/tasks/:taskId）。説明・募集の状態と、自分の状態に応じた操作のボタンを出す。
// 作成者は出さない（作成するのは運営だけなので、誰が運営か分かってしまう。#28 の 6 節）。
// 運営も同じ画面からメンバーとして参加できる。
// サイトで提出するタスク（#75）では、「あなたの状態」に提出する内容の入力欄と、提出した内容（Markdown）を出す。
// 画像（PR 2）は入力欄の下の「画像を選ぶ」で添付し、提出した内容の下に並べる。
// クイズ（#75）では、問題と「回答する」を出す（QuizPanel.tsx）。自分で作ったクイズには挑戦できない。

type Load =
  | { state: "loading" }
  | { state: "not_found" }
  | { state: "error"; reason: LoadFailure }
  | { state: "ready"; task: MemberTaskDetail };

type Action = "join" | "submit" | "withdraw" | "leave" | "edit";

/** 操作ごとの、結果の見出しと、成功したときに出す文。name は開発者ツールに残すログ用 */
const actionTexts: Record<Action, { name: string; done: string; failed: string; detail?: string }> =
  {
    join: {
      name: "参加",
      done: "参加しました",
      failed: "参加できませんでした",
      detail: "取り組んだ成果を Discord で提出したら、「判定をお願いする」を押してください。",
    },
    submit: {
      name: "判定の依頼",
      done: "判定をお願いしました",
      failed: "判定をお願いできませんでした",
      detail: "運営の確認をお待ちください。",
    },
    withdraw: {
      name: "取り下げ",
      done: "判定の依頼を取り下げました",
      failed: "判定の依頼を取り下げられませんでした",
    },
    leave: { name: "辞退", done: "辞退しました", failed: "辞退できませんでした" },
    edit: {
      name: "内容の修正",
      done: "提出した内容を直しました",
      failed: "提出した内容を直せませんでした",
      detail: "運営の確認をお待ちください。",
    },
  };

/** サイトで提出するタスクに参加したときの案内（参加の結果の本文） */
const SITE_JOIN_DETAIL = "取り組んだ成果を書いたら、「判定をお願いする」を押してください。";
/** クイズに挑戦し始めたときの案内 */
const QUIZ_JOIN_DETAIL = "全問正解で完了になります。下の問題に答えてください。";

/** サイトで提出するタスクの、判定依頼と修正で送る内容 */
type SiteContent = {
  body: string;
  images: ImageSelection;
  /** 直し始めたときに読んだ提出物の版（修正だけ）。違えば API が 409 edit_conflict を返す */
  revision?: number;
};

/**
 * 操作の API を呼ぶ。参加・辞退は /participation、判定依頼・取り下げ・内容の修正は /participation/submission。
 * content はサイトで提出するタスクの、提出する内容と画像（判定依頼と修正）。画像を送るため multipart/form-data で送る
 * （残す画像の ID と新しい画像。送らなかった画像は外れる）。
 * Discord で提出するタスクの判定依頼は、いままでどおり本文 {} を送る（API は本文なしと同じに扱う）
 */
function callAction(action: Action, taskId: string, content: SiteContent | undefined) {
  const participation = client.api.tasks[":taskId"].participation;
  const param = { param: { taskId } };
  const form = content && {
    body: content.body,
    images: content.images.files,
    keepImageIds: content.images.keptIds,
  };
  switch (action) {
    case "join":
      return participation.$post(param);
    case "leave":
      return participation.$delete(param);
    case "submit":
      return form
        ? participation.submission.$post({ ...param, form })
        : participation.submission.$post({ ...param, json: {} });
    case "edit":
      // 版が分からない（提出物を読めていない）ときは、画像を変えずに本文だけを送る
      return form && content.revision !== undefined
        ? participation.submission.$put({
            ...param,
            form: { ...form, revision: String(content.revision) },
          })
        : participation.submission.$put({ ...param, json: { body: content?.body ?? "" } });
    case "withdraw":
      return participation.submission.$delete(param);
  }
}

/** 使える書式の説明。remark-gfm を入れていないので、表・打ち消し線・チェックリストは使えない */
const FORMAT_HINT =
  "Markdown で書けます。使える書式: 見出し（#）、箇条書き（- か 1.）、強調（**太字**）、引用（>）、コード（`）、区切りの線（---）、リンク（[文字](https://…)）。表と、本文の中の画像は使えません（画像は下の「画像を選ぶ」で添付してください）。";

/** 提出する内容の入力欄。サイトで提出するタスクの、参加中と、承認待ちで直しているときに出す */
function SubmissionField({
  id,
  value,
  error,
  readOnly,
  inputRef,
  onChange,
}: {
  id: string;
  value: string;
  error?: string;
  readOnly: boolean;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onChange: (value: string) => void;
}) {
  return (
    <Field
      id={id}
      label="提出する内容"
      required
      hint={FORMAT_HINT}
      error={error}
      count={<RemainingCount id={id} value={value} max={SUBMISSION_BODY_MAX} />}
    >
      <textarea
        id={id}
        ref={inputRef}
        rows={8}
        value={value}
        // 送信中は readOnly にする（disabled にするとフォーカスが外れる）
        readOnly={readOnly}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputClass} ${borderFor(error)}`}
        {...describedBy(id, true, error, true)}
      />
    </Field>
  );
}

/** 提出した内容。カード（h2）の中の小見出しの下に、Markdown として出し、その下に添付した画像を並べる */
function SubmittedContent({
  submission,
}: {
  submission: NonNullable<MemberTaskDetail["submission"]>;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <h3 className="font-bold text-ink">提出した内容</h3>
      <div className="w-full rounded-2xl bg-sand-50 px-4 py-3">
        <LazyMarkdown>{submission.body}</LazyMarkdown>
      </div>
      <SubmissionImages images={submission.images} label="提出した画像" />
    </div>
  );
}

/** 詳細の項目 1 つ。小さな札の中に、項目名と値を縦に置く */
function Fact({
  label,
  wide = false,
  children,
}: {
  label: string;
  /** 狭い画面で 2 列ぶんの幅を使う（日時や名前のように長くなるもの） */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex min-w-0 flex-col gap-1 rounded-2xl bg-sand-50 px-4 py-3 ${
        wide ? "col-span-2 sm:col-span-1" : ""
      }`}
    >
      <dt className="text-xs font-bold text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

/** 詳細の項目を並べる */
function TaskFacts({ task }: { task: MemberTask }) {
  return (
    <dl className="grid w-full grid-cols-2 gap-2 sm:grid-cols-3">
      <Fact label="種類">{TASK_TYPE_LABELS[task.type]}</Fact>
      {/* 提出のしかたを選べるのは成長タスクだけなので、成長タスクにだけ出す */}
      {task.type === "growth" && (
        <Fact label="提出のしかた">{SUBMISSION_METHOD_LABELS[task.submissionMethod]}</Fact>
      )}
      <Fact label="ポイント">
        <span className="font-num text-xl font-semibold">
          <Points value={task.rewardPoints} />
        </span>
      </Fact>
      <Fact label="募集">
        <Badge tone={recruitmentTone(task)}>{recruitmentLabel(task)}</Badge>
      </Fact>
      <Fact label="参加人数">{participantLabel(task)}</Fact>
      {/* 成長タスクは締め切りを持たないので出さない */}
      {task.type !== "growth" && (
        <Fact label="締め切り" wide>
          {closesAtLabel(task)}
        </Fact>
      )}
    </dl>
  );
}

/**
 * 運営に参加を取り消されたことの知らせ。直近の参加が運営に外されたもので、外されてから 30 日以内のときだけ API が返す。
 * 理由（運営からのコメント）は改行をそのまま見せる。取り消した運営の名前は出さない。
 * 参加し直せる（募集中で定員に空きがある）ときは、続け方を添える
 */
function AdminReleaseNotice({ release, canRejoin }: { release: AdminRelease; canRejoin: boolean }) {
  return (
    <Notice kind="info" title="運営がこの参加を取り消しました" live={false}>
      <div className="flex flex-col gap-2">
        <p>
          取り消された日:{" "}
          <time dateTime={release.releasedAt}>{formatMonthDay(release.releasedAt)}</time>
        </p>
        {release.note !== null ? (
          <div>
            <p className="font-bold">運営からのコメント</p>
            <p className="leading-relaxed break-all whitespace-pre-wrap">{release.note}</p>
          </div>
        ) : (
          <p>理由は運営に確認してください。</p>
        )}
        {canRejoin && <p>続けるには、もう一度参加してください。</p>}
      </div>
    </Notice>
  );
}

/**
 * 判定の依頼が差し戻されたことの知らせ（#78）。参加中のあいだだけ API が返す。
 * 外されたとき（AdminReleaseNotice）と取り違えないよう、参加が続いていることと、次にすることを必ず添える
 */
function AdminReturnNotice({ returned }: { returned: AdminReturn }) {
  return (
    <Notice kind="info" title="運営が判定の依頼を差し戻しました" live={false}>
      <div className="flex flex-col gap-2">
        <p>
          差し戻された日:{" "}
          <time dateTime={returned.returnedAt}>{formatMonthDay(returned.returnedAt)}</time>
        </p>
        <div>
          <p className="font-bold">直してほしい点</p>
          <p className="leading-relaxed break-all whitespace-pre-wrap">{returned.note}</p>
        </div>
        <p>参加は続いています。直したら、もう一度「判定をお願いする」を押してください。</p>
      </div>
    </Notice>
  );
}

/**
 * 承認が取り消されて承認待ちに戻ったことの知らせ（#78）。戻ったままの承認待ちのあいだだけ API が日時を返す。
 * 取り消しに理由の欄はないので、外されたとき（AdminReleaseNotice）と同じく、運営に確認してもらう
 */
function ApprovalReversedNotice({ reversedAt }: { reversedAt: string }) {
  return (
    <Notice kind="info" title="運営が承認を取り消しました" live={false}>
      <div className="flex flex-col gap-2">
        <p>
          取り消された日: <time dateTime={reversedAt}>{formatMonthDay(reversedAt)}</time>
        </p>
        <p>
          付いていたポイントは差し引かれ、承認待ちに戻っています。理由は運営に確認してください。
        </p>
      </div>
    </Notice>
  );
}

/** サーバーにある画像をすべて残し、新しい画像はない選び方（直し始める前・取り下げたあとの初期値） */
function serverSelection(task: MemberTaskDetail): ImageSelection {
  return { keptIds: (task.submission?.images ?? []).map((image) => image.id), files: [] };
}

/** 新しく参加できないときの理由 */
function cannotJoinMessage(task: MemberTask): string {
  return recruitmentLabel(task) === "満員"
    ? "満員のため、いまは参加できません。空きが出れば参加できます。"
    : "募集が終了したため、参加できません。";
}

/** 詳細を読み込み、表示する状態にする。失敗も状態として返す（例外は投げない） */
async function fetchDetail(taskId: string): Promise<Load> {
  try {
    const res = await client.api.tasks[":taskId"].$get({ param: { taskId } });
    if (res.status === 404) return { state: "not_found" };
    // 401 や 500 はルートの型に出てこないので、number に広げて見る
    const status: number = res.status;
    if (!res.ok) throw responseError(status);
    return { state: "ready", task: memberTaskDetailSchema.parse(await res.json()) };
  } catch (e) {
    console.error("タスクを読み込めませんでした", e);
    return { state: "error", reason: failureOf(e) };
  }
}

export function TaskDetailPage() {
  const { taskId = "" } = useParams();
  // ID の形でなければ、そのタスクはない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(taskId)) return <TaskNotFound />;
  // タスクが変わったら中身を作り直し、前のタスクの表示・結果・確認・実行中の状態を持ち越さない
  return <TaskDetail key={taskId} taskId={taskId} />;
}

/** 一覧へ戻るボタン。タスク詳細のどの表示（読み込み中・見つからない・失敗）でも先頭に出す */
function BackToTasks() {
  return (
    <div>
      <ButtonLink to="/tasks" variant="text" size="sm" className="-ml-3">
        <span aria-hidden="true">←</span>
        タスク一覧へ戻る
      </ButtonLink>
    </div>
  );
}

/** 見つからないときの見出し */
function notFoundTitle() {
  return (
    <PageTitle title="タスクが見つかりません">
      削除されたか、URL が間違っている可能性があります。
    </PageTitle>
  );
}

function TaskNotFound() {
  return (
    <>
      <BackToTasks />
      {notFoundTitle()}
    </>
  );
}

function TaskDetail({ taskId }: { taskId: string }) {
  const me = useMe();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  /** 実行中の操作。押せないようにし、二重に送らない。answer はクイズの回答（QuizPanel が送る） */
  const [running, setRunning] = useState<Action | "answer" | null>(null);
  /** 操作の結果。unauthorized なら、ほかの画面と同じくログインし直す案内を出す */
  const [result, setResult] = useState<ActionResultValue | null>(null);
  /** 辞退の確認を出しているか。出しているときは、開いたボタン（やめたらフォーカスを戻す先）を持つ */
  const [confirmingLeave, setConfirmingLeave] = useState<{ opener: HTMLElement } | null>(null);
  // ---- サイトで提出するタスク（#75）の入力欄 ----
  const fieldId = useId();
  /** 入力欄の中身。null なら、サーバーにある提出物（なければ空）をそのまま出す（取り下げたあとの初期値にもなる） */
  const [draft, setDraft] = useState<string | null>(null);
  /** 入力欄のエラー（空・長すぎなど）。送る前に API と同じスキーマで確かめる */
  const [fieldError, setFieldError] = useState<string | undefined>(undefined);
  /** 承認待ちで「内容を直す」を押し、入力欄を出しているか */
  const [editing, setEditing] = useState(false);
  /** 直している途中に、ほかの画面で提出物が変わっていた（409 edit_conflict）。入力欄の上に、いま保存されている内容を出す */
  const [editConflicted, setEditConflicted] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  // ---- 添付する画像（#75 の PR 2） ----
  const pickerId = useId();
  /** 残す画像と新しい画像。null なら、サーバーにある画像をすべて残し、新しい画像はない */
  const [imageSelection, setImageSelection] = useState<ImageSelection | null>(null);
  /** 画像のエラー（選んだときの枚数・大きさ・種類と、API が断った理由） */
  const [imageError, setImageError] = useState<string | undefined>(undefined);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  /**
   * 「内容を直す」「やめる」を押すと、押したボタンが消える。描画のあとに、移す先（入力欄か「内容を直す」）へフォーカスを移す
   */
  const focusAfterToggle = useRef<"field" | "editButton" | null>(null);
  useEffect(() => {
    const target = focusAfterToggle.current;
    focusAfterToggle.current = null;
    if (target === "field") inputRef.current?.focus();
    if (target === "editButton") editButtonRef.current?.focus();
  }, [editing]);
  /**
   * 詳細の読み込みの世代番号。読み込みを始めるたびに増やし、最後に始めた読み込みの結果だけを表示に使う。
   * 遅れて届いた古い応答で、新しい状態を上書きしないため
   */
  const generation = useRef(0);
  /** 操作の実行中か。state は次の描画まで変わらないので、続けて押されたときの判定にはこちらを使う */
  const runningRef = useRef(false);
  /**
   * この画面がまだ表示されているか。別のタスクへ移ると作り直されるので、前の画面で走っていた操作の応答が
   * あとから届いても、読み直しや結果の表示をしないために使う
   */
  const aliveRef = useRef<{ current: boolean }>({ current: true });
  useEffect(() => {
    const alive = { current: true };
    aliveRef.current = alive;
    return () => {
      alive.current = false;
    };
  }, []);

  /** 詳細を読み直す。表示中の内容は、読み終わるまでそのまま残す。最後に始めた読み込みの結果だけを使う */
  const reload = useCallback(async () => {
    const gen = ++generation.current;
    const next = await fetchDetail(taskId);
    if (gen === generation.current) setLoad(next);
  }, [taskId]);

  // 画面を開いたとき（と、別のタスクに移ったとき）に読み込む
  useEffect(() => {
    let ignore = false;
    const gen = ++generation.current;
    void fetchDetail(taskId).then((next) => {
      if (!ignore && gen === generation.current) setLoad(next);
    });
    return () => {
      ignore = true;
    };
  }, [taskId]);

  const retry = useCallback(() => {
    setLoad({ state: "loading" });
    void reload();
  }, [reload]);

  async function run(action: Action) {
    // 操作のボタンは読み込めたあとにしか出ない。送り先は URL の値ではなく、API が返したタスクの ID にする
    if (runningRef.current || load.state !== "ready") return;
    // 辞退の確認を開いているあいだは、辞退の確定のほかは受け付けない
    if (confirmingLeave !== null && action !== "leave") return;
    const targetId = load.task.id;
    const site = load.task.submissionMethod === "site";
    // サイトで提出するタスクの判定依頼と修正は、提出する内容と画像を送る。送る前に API と同じスキーマで確かめる
    let content: SiteContent | undefined;
    if (site && (action === "submit" || action === "edit")) {
      const parsed = submissionBodySchema.safeParse(draft ?? load.task.submission?.body ?? "");
      if (!parsed.success) {
        setResult(null);
        setFieldError(parsed.error.issues[0]?.message ?? "提出する内容を確認してください");
        inputRef.current?.focus();
        return;
      }
      // 残す画像は、いまサーバーにあるものだけにする（ほかの画面で外された画像の ID を送って、もう一度断られないように）
      const selection = imageSelection ?? serverSelection(load.task);
      const serverImageIds = new Set(load.task.submission?.images.map((image) => image.id));
      content = {
        body: parsed.data,
        images: {
          files: selection.files,
          keptIds: selection.keptIds.filter((id) => serverImageIds.has(id)),
        },
        revision: action === "edit" ? load.task.submission?.revision : undefined,
      };
    }
    runningRef.current = true;
    setRunning(action);
    setResult(null);
    const texts = actionTexts[action];
    const failed = texts.failed;
    try {
      const alive = aliveRef.current;
      const res = await callAction(action, targetId, content);
      // 応答を待つあいだに画面を離れていたら、何もしない
      if (!alive.current) return;
      // 辞退は応答が返るまで確認を開いたまま「送信中…」を出していたので、結果が出たら閉じる
      setConfirmingLeave(null);
      if (res.ok) {
        // 成長タスクは「挑戦する」なので、結果の言葉もそろえる
        const growthJoin = action === "join" && load.task.type === "growth";
        setResult({
          kind: "success",
          title: growthJoin ? "挑戦を始めました" : texts.done,
          message:
            action === "join" && site
              ? SITE_JOIN_DETAIL
              : action === "join" && load.task.submissionMethod === "quiz"
                ? QUIZ_JOIN_DETAIL
                : texts.detail,
        });
        // 送った内容はサーバーに入ったので、入力欄は読み直した提出物から出す
        setDraft(null);
        setEditing(false);
        setEditConflicted(false);
        setFieldError(undefined);
        setImageSelection(null);
        setImageError(undefined);
        // 応答は自分の進捗だけなので、参加人数や募集の状態も含めて詳細を読み直す。
        // 読み直しが終わるまでは操作を受け付けない（古い表示のまま、もう一度押されないように）
        await reload();
        return;
      }
      // requireUser が返す 401 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      // 提出する内容をサーバーが断った（画像の中身の種類のほかは、送る前に確かめているので、ふつうは出ない）。
      // 画像の理由なら画像を選ぶ欄に、ほかは入力欄に結び付けて出す
      if (status === 400 && content !== undefined) {
        const error: unknown = await res.json().catch(() => null);
        const issue =
          error && typeof error === "object" && "issues" in error && Array.isArray(error.issues)
            ? (error.issues[0] as { message?: unknown; path?: unknown } | undefined)
            : undefined;
        const message = typeof issue?.message === "string" ? issue.message : undefined;
        const field = Array.isArray(issue?.path) ? issue.path[0] : undefined;
        if (field === "images" || field === "keepImageIds") {
          setImageError(message ?? "添付する画像を確認してください");
          imageInputRef.current?.focus();
          return;
        }
        setFieldError(message ?? "提出する内容を確認してください");
        inputRef.current?.focus();
        return;
      }
      // 403 は、自分で作ったクイズに挑戦しようとした（own_quiz）。状態の食い違いと同じく、理由を伝えて読み直す
      if (status === 409 || status === 403) {
        const body: ConflictBody = await res.json();
        // ほかの画面で提出物が変わっていただけ（edit_conflict）なら、状態は同じなので、入力中の内容と選んだ画像を残して送り直せるようにする。
        // 捨ててしまうと、書いた文章を取り戻せない。次に送るときは、読み直した最新の版と画像に合わせて送る
        const keepInput = body.error === "edit_conflict";
        setEditConflicted(keepInput);
        if (!keepInput) {
          // 状態が変わっていた（運営が先に承認した など）ので、直している途中の表示はやめ、最新の状態に合わせる
          setEditing(false);
          setImageSelection(null);
        }
        setImageError(undefined);
        setResult({
          kind: "error",
          title: failed,
          message: keepInput
            ? `${conflictMessage(body)}入力中の内容と選んだ画像は残しています。確かめてから、もう一度送ってください。`
            : `${conflictMessage(body)}最新の状態を表示しています。`,
        });
        // 状態が画面の表示と食い違っているので、最新の状態を読み直す
        await reload();
        return;
      }
      if (status === 404) {
        // タスクが消えていれば、読み直すと「見つかりません」になる
        await reload();
        return;
      }
      if (status === 401) {
        setResult({ kind: "unauthorized" });
        return;
      }
      // 操作が多すぎた（レート制限）。状態は変わっていないので、読み直さない
      if (status === 429) {
        setResult({ kind: "error", title: failed, message: RATE_LIMITED_MESSAGE });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error(`タスクの${texts.name}に失敗しました`, e);
      setConfirmingLeave(null);
      setResult({
        kind: "error",
        title: failed,
        message: "処理に失敗しました。もう一度お試しください。",
      });
    } finally {
      runningRef.current = false;
      setRunning(null);
    }
  }

  const back = <BackToTasks />;

  // どの表示でも、見出し（PageTitle）を戻るボタンのすぐ後ろの同じ位置に置く。
  // 位置がそろっていると、読み込み中 → 表示・失敗 → やり直しのあいだも同じ h1 のまま中身だけが変わり、
  // h1 にあるフォーカスが外れない（作り直されると、フォーカスが body に落ちる）
  if (load.state === "loading") {
    return (
      <>
        {back}
        <PageTitle title="タスク" />
        <Loading />
      </>
    );
  }
  if (load.state === "not_found") {
    return (
      <>
        {back}
        {notFoundTitle()}
      </>
    );
  }
  if (load.state === "error") {
    return (
      <>
        {back}
        <PageTitle title="タスク" />
        <LoadError
          title="タスクを読み込めませんでした"
          reason={load.state === "error" ? load.reason : "failed"}
          onRetry={retry}
        />
      </>
    );
  }

  const { task } = load;
  const my = task.myProgress;
  const busy = running !== null;
  const site = task.submissionMethod === "site";
  /** 入力欄に出す内容。直し始める前は、サーバーにある提出物（なければ空） */
  const fieldValue = draft ?? task.submission?.body ?? "";

  // 確認のあいだも残し（押せない状態にする）、やめたらここへフォーカスを戻す
  const leaveButton = (
    <Button
      variant="text"
      onClick={(e) => {
        if (runningRef.current || confirmingLeave) return;
        setResult(null);
        setConfirmingLeave({ opener: e.currentTarget });
      }}
      aria-disabled={busy || confirmingLeave !== null}
    >
      辞退する
    </Button>
  );

  /** 画像を選ぶ欄。入力欄のすぐ下に出す */
  const imagePicker = (
    <SubmissionImagePicker
      id={pickerId}
      existing={task.submission?.images ?? []}
      selection={imageSelection ?? serverSelection(task)}
      error={imageError}
      busy={busy}
      inputRef={imageInputRef}
      onChange={setImageSelection}
      onError={setImageError}
    />
  );

  const submissionField = (
    <SubmissionField
      id={fieldId}
      value={fieldValue}
      error={fieldError}
      readOnly={busy}
      inputRef={inputRef}
      onChange={(value) => {
        setDraft(value);
        // 直し始めたら、エラーは消す
        setFieldError(undefined);
      }}
    />
  );

  /**
   * サイトで提出するタスクの「あなたの状態」の中身（#75）。
   * 参加中は入力欄と「判定をお願いする」、承認待ちは提出した内容と「内容を直す」「判定の依頼を取り下げる」、
   * 承認待ちで直しているときは入力欄と「直した内容を保存する」「やめる」、完了は提出した内容
   */
  // 部品（<SiteSubmissionStatus />）にすると描画のたびに別の部品として作り直され、入力欄のフォーカスが外れるので、関数として呼ぶ
  function siteSubmissionStatus() {
    if (my?.status === "in_progress") {
      return (
        <>
          <p>取り組んだ成果を下の欄に書いて「判定をお願いする」を押すと、運営が確認します。</p>
          {submissionField}
          {imagePicker}
          <div className="flex flex-wrap items-center gap-4">
            <Button onClick={() => run("submit")} aria-disabled={busy || confirmingLeave !== null}>
              {running === "submit" ? "送信中…" : "判定をお願いする"}
            </Button>
            {leaveButton}
          </div>
        </>
      );
    }
    if (my?.status === "submitted" && editing) {
      return (
        <>
          {editConflicted && task.submission && (
            <>
              <p>いま保存されている内容は、次のとおりです。</p>
              <SubmittedContent submission={task.submission} />
            </>
          )}
          {submissionField}
          {imagePicker}
          <div className="flex flex-wrap items-center gap-4">
            <Button onClick={() => run("edit")} aria-disabled={busy}>
              {running === "edit" ? "送信中…" : "直した内容を保存する"}
            </Button>
            <Button
              variant="text"
              onClick={() => {
                if (runningRef.current) return;
                focusAfterToggle.current = "editButton";
                setEditing(false);
                setEditConflicted(false);
                setDraft(null);
                setFieldError(undefined);
                setImageSelection(null);
                setImageError(undefined);
              }}
              aria-disabled={busy}
            >
              やめる
            </Button>
          </div>
        </>
      );
    }
    if (my?.status === "submitted") {
      return (
        <>
          {task.approvalReversedAt !== null && (
            <ApprovalReversedNotice reversedAt={task.approvalReversedAt} />
          )}
          <p>運営の確認を待っています。</p>
          {task.submission && <SubmittedContent submission={task.submission} />}
          <div className="flex flex-wrap items-center gap-4">
            <Button
              ref={editButtonRef}
              variant="outline"
              onClick={() => {
                if (runningRef.current || confirmingLeave) return;
                setResult(null);
                focusAfterToggle.current = "field";
                setDraft(task.submission?.body ?? "");
                setImageSelection(null);
                setImageError(undefined);
                setEditConflicted(false);
                setEditing(true);
              }}
              aria-disabled={busy || confirmingLeave !== null}
            >
              内容を直す
            </Button>
            <Button
              variant="outline"
              onClick={() => run("withdraw")}
              aria-disabled={busy || confirmingLeave !== null}
            >
              {running === "withdraw" ? "送信中…" : "判定の依頼を取り下げる"}
            </Button>
            {leaveButton}
          </div>
        </>
      );
    }
    if (my?.status === "completed") {
      return (
        <>
          <p>運営に承認されました。お疲れさまでした。</p>
          {task.submission && <SubmittedContent submission={task.submission} />}
        </>
      );
    }
    return null;
  }

  return (
    <>
      {back}
      <PageTitle title={task.title} />

      {/* 操作すると押したボタンが消えるので、結果が出たらここへフォーカスを移す */}
      <ActionResult result={result} />

      <Card title="タスクの情報">
        <TaskFacts task={task} />
        {/* 運営には、承認・非承認をする参加者の画面への入口を出す。本当の権限チェックは API 側で行っている */}
        {me.isAdmin && (
          <TextLink to={`/admin/tasks/${encodeURIComponent(task.id)}/participants`}>
            参加者の画面を開く（運営）
          </TextLink>
        )}
      </Card>

      <Card title="説明">
        {/* 改行をそのまま見せる */}
        <p className="w-full leading-relaxed break-all whitespace-pre-wrap">{task.description}</p>
      </Card>

      <Card title="あなたの状態">
        <p>
          <Badge tone={myStatusTone(my)}>{myStatusLabel(my)}</Badge>
        </p>

        {/* 運営に外された参加の知らせ（#65）。開いたときに出ているものなので、live region にはしない */}
        {my === null && task.adminRelease && (
          <AdminReleaseNotice
            release={task.adminRelease}
            canRejoin={task.recruitmentStatus === "open"}
          />
        )}

        {my === null &&
          (task.ownQuiz ? (
            // 作った本人は挑戦できない（API も 403 own_quiz で断る）
            <p>自分で作ったクイズには挑戦できません。</p>
          ) : task.recruitmentStatus === "open" ? (
            <Button onClick={() => run("join")} aria-disabled={busy}>
              {running === "join" ? "送信中…" : joinLabel(task.type)}
            </Button>
          ) : (
            <p>{cannotJoinMessage(task)}</p>
          ))}

        {my?.status === "in_progress" && task.adminReturn && (
          <AdminReturnNotice returned={task.adminReturn} />
        )}

        {site ? (
          siteSubmissionStatus()
        ) : task.submissionMethod === "quiz" ? (
          <QuizPanel
            task={task}
            leaveButton={leaveButton}
            busy={busy || confirmingLeave !== null}
            runningRef={runningRef}
            onRunning={(value) => setRunning(value ? "answer" : null)}
            onResult={setResult}
            reload={reload}
          />
        ) : (
          <>
            {/* 判定の依頼の前（参加中）だけに出す。承認待ちでは、下の「運営の確認を待っています。」だけにする */}
            {my?.status === "in_progress" && (
              <p>
                取り組んだ成果は Discord
                で提出してください。提出したら「判定をお願いする」を押すと、運営が確認します。
              </p>
            )}
            {/* 締め切りは参加の受け付けの期限で、参加中の人の判定の依頼は止めない。締め切りのあるタスクでは、過ぎる前から書いておく */}
            {my?.status === "in_progress" &&
              (task.closesAt !== null || recruitmentLabel(task) === "募集終了") && (
                <p>締め切りや募集の終了のあとでも、参加中の人は判定をお願いできます。</p>
              )}
            {my?.status === "submitted" && task.approvalReversedAt !== null && (
              <ApprovalReversedNotice reversedAt={task.approvalReversedAt} />
            )}
            {my?.status === "submitted" && <p>運営の確認を待っています。</p>}
            {my?.status === "completed" && <p>運営に承認されました。お疲れさまでした。</p>}

            {(my?.status === "in_progress" || my?.status === "submitted") && (
              <div className="flex flex-wrap items-center gap-4">
                {my.status === "in_progress" ? (
                  <Button
                    onClick={() => run("submit")}
                    aria-disabled={busy || confirmingLeave !== null}
                  >
                    {running === "submit" ? "送信中…" : "判定をお願いする"}
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    onClick={() => run("withdraw")}
                    aria-disabled={busy || confirmingLeave !== null}
                  >
                    {running === "withdraw" ? "送信中…" : "判定の依頼を取り下げる"}
                  </Button>
                )}
                {leaveButton}
              </div>
            )}
          </>
        )}

        {/* 辞退は戻せないので、もう一度確かめてから送る */}
        {confirmingLeave && (my?.status === "in_progress" || my?.status === "submitted") && (
          <ConfirmAction
            question="このタスクを辞退しますか？"
            detail={
              <p>
                辞退すると参加から外れます。
                {site && task.submission !== null && "提出した内容は消えます。"}
                募集中であれば、あとから参加し直せます。
              </p>
            }
            confirmLabel="辞退を確定する"
            size="md"
            opener={confirmingLeave.opener}
            busy={busy}
            onConfirm={() => void run("leave")}
            onCancel={() => setConfirmingLeave(null)}
          />
        )}
      </Card>
    </>
  );
}
