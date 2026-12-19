import {
  CREATABLE_TASK_TYPES,
  type CreatableTaskType,
  type CreateTaskInput,
  TASK_DESCRIPTION_MAX,
  TASK_TITLE_MAX,
  TASK_TYPE_LABELS,
  closesAtPastIssues,
  createTaskSchema,
  taskTextLength,
} from "@app/shared";
import {
  type FormEvent,
  type MouseEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { client, RATE_LIMITED_MESSAGE } from "../api";
import { Button, focusRing } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { SessionExpired } from "../components/LoadState";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";
import { TextLink } from "../components/TextLink";

// 運営がタスクを新しく作るページ（/admin/tasks/new）。
// 入力の決まりは API と同じ createTaskSchema で先に確かめ、API が返したエラーも同じ形で項目の下に出す。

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
  return name;
}

/** 一緒に扱う入力欄のまとまり。「あり / なし」とその入力欄は、片方だけを空に戻さない */
const fieldGroups: (keyof FormValues)[][] = [
  // 種類が変わっても定員・締め切りの入力は隠すだけで消さないので、別のまとまりにする
  ["type"],
  ["title"],
  ["description"],
  ["rewardPoints"],
  ["hasCapacity", "capacity"],
  ["hasClosesAt", "closesAt"],
];

/**
 * 送信に成功したあとのフォーム。送った時点から変わっていないまとまりだけを空に戻し、
 * 応答を待つあいだに書き換えられたまとまりは残す。
 * （送信済みの内容がフォームに丸ごと残ると、もう一度「投稿」を押したときに同じタスクができるため）
 */
function clearSent(current: FormValues, sent: FormValues): FormValues {
  const next = { ...current };
  // 成長タスクとして送ったときは定員・締め切りを null で送っており、入力欄の値は送っていないので残す
  const unsent: (keyof FormValues)[] =
    sent.type === "growth" ? ["hasCapacity", "capacity", "hasClosesAt", "closesAt"] : [];
  for (const group of fieldGroups) {
    if (group.some((key) => unsent.includes(key))) continue;
    if (group.every((key) => current[key] === sent[key])) {
      for (const key of group) Object.assign(next, { [key]: emptyValues[key] });
    }
  }
  return next;
}

/** エラーの要約に並べる 1 件。押すとその項目の入力欄へ移る */
type SummaryItem = { name: FieldName; message: string };

type Submit =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; title: string; taskId: string }
  // items は項目ごとのエラー（要約に出す）。項目に結び付かない失敗（通信の失敗など）では省く
  | { status: "error"; message: string; items?: SummaryItem[] }
  /** ログインの期限が切れていた（401）。ほかの画面と同じく、ログインし直す案内を出す */
  | { status: "unauthorized" };

/** 画面での項目の並び順。エラーの要約もこの順に並べる */
const fieldOrder: FieldName[] = [
  "type",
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

/** 動きを減らす設定（prefers-reduced-motion）なら、スクロールを一瞬で済ませる */
function scrollBehavior(): ScrollBehavior {
  const reduce =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return reduce ? "auto" : "smooth";
}

/** 入力欄の値を、API に送る形に直す */
function toInput(values: FormValues): Record<keyof CreateTaskInput, unknown> {
  // 成長タスクは常時解放なので、隠れた定員・締め切りの入力が残っていても送らない
  const limited = values.type !== "growth";
  return {
    // 未選択は undefined にして、スキーマの必須のエラーにする
    type: values.type === "" ? undefined : values.type,
    title: values.title,
    description: values.description,
    rewardPoints: toInteger(values.rewardPoints),
    // 予約して公開する機能はないので、作った時点で募集中にする
    status: "open",
    capacity: limited && values.hasCapacity ? toInteger(values.capacity) : null,
    closesAt: limited && values.hasClosesAt ? jstToUtcIso(values.closesAt) : null,
  };
}

/**
 * zod のエラー一覧から、項目ごとに最初の 1 つを取り出す。
 * 画面のどの欄にも結び付かないエラーがあれば hasOther が true になる（利用者には直しようがない）
 */
function toFieldErrors(issues: readonly { path: readonly unknown[]; message: string }[]): {
  errors: FieldErrors;
  hasOther: boolean;
} {
  const errors: FieldErrors = {};
  let hasOther = false;
  for (const issue of issues) {
    const name = issue.path[0];
    if (typeof name === "string" && fieldNames.has(name)) {
      errors[name as FieldName] ??= issue.message;
    } else {
      hasOther = true;
    }
  }
  return { errors, hasOther };
}

const INVALID_INPUT_MESSAGE = "入力内容を確認してください";
const FAILED_MESSAGE = "処理に失敗しました。もう一度お試しください";

const inputClass = `w-full rounded-2xl border bg-white px-4 py-3 text-ink ${focusRing}`;

function borderFor(error: string | undefined) {
  return error ? "border-2 border-red-700" : "border-sand-600 hover:border-ink";
}

/** 項目名の横に付ける「※必須 / 任意」の印 */
function RequirementMark({ required = false }: { required?: boolean }) {
  return (
    <span
      className={`ml-2 rounded-full px-2 py-0.5 text-xs font-bold ${required ? "bg-red-50 text-red-700" : "bg-sand-100 text-ink-muted"}`}
    >
      {required ? "※必須" : "任意"}
    </span>
  );
}

/** ラベル・補足・エラーをまとめた入力欄の枠 */
function Field({
  id,
  label,
  required,
  hint,
  error,
  count,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
  /** 入力欄の下に出す「残り◯文字」（RemainingCount） */
  count?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex w-full flex-col gap-2">
      <label htmlFor={id} className="font-bold text-ink">
        {label}
        <RequirementMark required={required} />
      </label>
      {hint && (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      )}
      {children}
      {count}
      {error && (
        <p id={`${id}-error`} className="text-sm font-bold text-red-700">
          ＊{error}
        </p>
      )}
    </div>
  );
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

/** 入力欄に付ける aria 属性。補足・残りの文字数・エラーを読み上げソフトにも伝える */
function describedBy(id: string, hint: boolean, error: string | undefined, count = false) {
  const ids = [hint && `${id}-hint`, count && `${id}-count`, error && `${id}-error`]
    .filter(Boolean)
    .join(" ");
  return { "aria-describedby": ids || undefined, "aria-invalid": error ? true : undefined };
}

/**
 * 「残り◯文字」の表示。保存するときと同じく、前後の空白を取って NFC にしてからコードポイントで数える（taskTextLength）。
 * 打つたびに読み上げるとうるさいので live region にはせず、aria-describedby で入力欄に結び付ける
 */
function RemainingCount({ id, value, max }: { id: string; value: string; max: number }) {
  const left = max - taskTextLength(value);
  return (
    <p
      id={`${id}-count`}
      className={`text-sm ${left < 0 ? "font-bold text-red-700" : "text-ink-muted"}`}
    >
      {left >= 0 ? `残り${left}文字` : `${-left}文字多すぎます`}
    </p>
  );
}

/**
 * 送信の結果（成功・失敗）。結果が出るたびにここへフォーカスを移し、読み上げソフトにも伝える。
 * 失敗が 2 回続いて中身が同じでも、送信ボタンなどからフォーカスが移るので読み上げられる。
 * 失敗の中身は、項目ごとのエラーへのリンクの一覧（エラーの要約）。
 * ActionResult と同じく、読み上げはフォーカスの移動の 1 つだけにする（囲みを role="group" にして見出しを名前、本文を説明にし、中の Notice は live region にしない）
 */
function SubmitResult({
  submit,
  errors,
  onJump,
}: {
  submit: Submit;
  /** いま項目の下に出ているエラー。直した項目や隠れた項目のリンクは、要約からも外す（押しても移る先がないため） */
  errors: FieldErrors;
  /** 要約のリンクを押したとき。その項目の入力欄へフォーカスを移す */
  onJump: (name: FieldName) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  /** 結果の囲み。フォーカスを移す先で、見出しを名前、本文を説明にする */
  const boxProps = {
    ref: box,
    tabIndex: -1,
    role: "group",
    "aria-labelledby": titleId,
    "aria-describedby": bodyId,
    className: `rounded-2xl ${focusRing}`,
  } as const;

  useEffect(() => {
    if (submit.status === "idle" || submit.status === "loading") return;
    // 結果の表示はフォームより上にあるので、ページの先頭まで戻す。focus でのスクロールとぶつからないよう、focus では動かさない
    box.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }, [submit]);

  if (submit.status === "ok") {
    return (
      <div {...boxProps}>
        <Notice
          kind="success"
          title="タスクを作成しました"
          live={false}
          titleId={titleId}
          bodyId={bodyId}
        >
          <p>
            「{submit.title}」を作成しました。
            <TextLink to={`/tasks/${encodeURIComponent(submit.taskId)}`}>
              作成したタスクを見る
            </TextLink>
          </p>
          <p>続けて別のタスクを作ることもできます。</p>
        </Notice>
      </div>
    );
  }
  if (submit.status === "unauthorized") {
    return (
      <div {...boxProps}>
        {/* ログインし直すとログイン状態を確かめ直すあいだ、このページごと外れるので、入力した内容は消える */}
        <SessionExpired live={false} titleId={titleId} bodyId={bodyId}>
          ログインし直すと、入力した内容は消えます。必要な内容は、先に控えてください。
        </SessionExpired>
      </div>
    );
  }
  if (submit.status === "error") {
    const items = (submit.items ?? []).filter((item) => errors[item.name]);
    return (
      <div {...boxProps}>
        <Notice
          kind="error"
          title="タスクを作成できませんでした"
          live={false}
          titleId={titleId}
          bodyId={bodyId}
        >
          <p>{submit.message}</p>
          {items.length > 0 && (
            <ul className="mt-2 list-disc pl-6">
              {items.map((item) => (
                <li key={item.name}>
                  {/* 押したらページ内の入力欄へ移るだけなので、URL と履歴は変えない */}
                  <TextLink
                    to={{ hash: item.name }}
                    onClick={(e) => {
                      e.preventDefault();
                      onJump(item.name);
                    }}
                  >
                    {item.message}
                  </TextLink>
                </li>
              ))}
            </ul>
          )}
        </Notice>
      </div>
    );
  }
  return null;
}

/** 入力欄に何か入っているか。「戻る」で消える前に確かめるかどうかに使う */
function isDirty(values: FormValues): boolean {
  return (Object.keys(emptyValues) as (keyof FormValues)[]).some(
    (key) => values[key] !== emptyValues[key],
  );
}

export function AdminTaskNewPage() {
  const id = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const [values, setValues] = useState<FormValues>(emptyValues);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submit, setSubmit] = useState<Submit>({ status: "idle" });
  /** 入力の途中で「戻る」を押し、確認を出しているところ。押した「戻る」（やめたらフォーカスを戻す先）を持つ */
  const [confirmingBack, setConfirmingBack] = useState<{ opener: HTMLElement } | null>(null);
  /**
   * 締め切り日時の欄の min。いまの時刻で決まり、描画中には時刻を読めないので、
   * 「あり」を選んだときと欄にフォーカスしたときに決め直す
   */
  const [closesAtMin, setClosesAtMin] = useState<string>();
  const refreshClosesAtMin = () => setClosesAtMin(minClosesAtValue(Date.now()));

  const f = (name: FieldName) => `${id}-${name}`;

  function update<K extends keyof FormValues>(name: K, value: FormValues[K]) {
    setValues((prev) => ({ ...prev, [name]: value }));
    // 直しはじめた項目のエラーは消す
    setErrors((prev) => ({ ...prev, [fieldOf(name)]: undefined }));
  }

  function selectType(type: CreatableTaskType) {
    update("type", type);
    // 隠れる・現れる定員と締め切りの欄に、前のエラーを残さない
    setErrors((prev) => ({ ...prev, capacity: undefined, closesAt: undefined }));
  }

  function leave() {
    // URL を直接開いたときは戻る先がないので、運営画面のホームへ移る
    if (location.key === "default") navigate("/admin");
    else navigate(-1);
  }

  function goBack(e: MouseEvent<HTMLButtonElement>) {
    // 入力の途中なら、消えてしまう前に確かめる
    if (isDirty(values)) setConfirmingBack({ opener: e.currentTarget });
    else leave();
  }

  /** エラーの要約のリンクから、その項目の入力欄（種類は最初の選択肢）へフォーカスを移す */
  function jumpTo(name: FieldName) {
    const target = document.getElementById(f(name));
    target?.focus();
    target?.scrollIntoView?.({ block: "center", behavior: scrollBehavior() });
  }

  /** 失敗の表示を出す。項目ごとのエラーは、画面の並び順で要約にも並べる */
  function showErrors(fieldErrors: FieldErrors, message: string) {
    setErrors(fieldErrors);
    const items = fieldOrder.flatMap((name) => {
      const error = fieldErrors[name];
      return error ? [{ name, message: error }] : [];
    });
    setSubmit({ status: "error", message, items });
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // 送信中にもう一度押されても、重ねて作らない
    if (submit.status === "loading") return;

    const input = toInput(values);
    const parsed = createTaskSchema.safeParse(input);
    // 締め切りがいまより後かは、いまの時刻で決まるのでスキーマとは別に確かめる（API も同じ関数で確かめる）
    const pastIssues = closesAtPastIssues(input, new Date());
    if (!parsed.success || pastIssues.length > 0) {
      const { errors: fieldErrors, hasOther } = toFieldErrors([
        ...(parsed.success ? [] : parsed.error.issues),
        ...pastIssues,
      ]);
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
      showErrors(fieldErrors, hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE);
      return;
    }

    // 送った時点の入力。応答を待つあいだに書き換えられたかどうかを見るために控える
    const sent = values;
    setErrors({});
    setSubmit({ status: "loading" });
    try {
      const res = await client.api.admin.tasks.$post({ json: parsed.data });
      if (res.status === 201) {
        const task = await res.json();
        setValues((current) => clearSent(current, sent));
        setSubmit({ status: "ok", title: task.title, taskId: task.id });
        return;
      }
      if (res.status === 400) {
        const body = await res.json();
        if (!("issues" in body)) throw new Error("API が 400 を返しました（issues なし）");
        const { errors: fieldErrors, hasOther } = toFieldErrors(body.issues);
        if (hasOther) console.error("入力欄に結び付かないエラーが返りました", body.issues);
        showErrors(fieldErrors, hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE);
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
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error("タスクの作成に失敗しました", e);
      setSubmit({ status: "error", message: FAILED_MESSAGE });
    }
  }

  return (
    <>
      <div>
        <Button variant="text" size="sm" onClick={goBack} className="-ml-3">
          <span aria-hidden="true">←</span>
          戻る
        </Button>
      </div>
      {/* alert / confirm は使わず、ページの中に出す。やめたら（Esc でも）押した「戻る」へフォーカスを戻す */}
      {confirmingBack && (
        <ConfirmAction
          question="入力した内容は保存されていません。戻ると消えますが、よろしいですか？"
          confirmLabel="内容を消して戻る"
          cancelLabel="入力を続ける"
          opener={confirmingBack.opener}
          onConfirm={leave}
          onCancel={() => setConfirmingBack(null)}
        />
      )}

      <PageTitle title="タスクを作成">メンバーが取り組むタスクを新しく作ります。</PageTitle>

      <SubmitResult submit={submit} errors={errors} onJump={jumpTo} />

      <form
        noValidate
        onSubmit={onSubmit}
        className="flex w-full flex-col gap-6 rounded-3xl bg-white p-5 shadow-soft sm:p-7"
      >
        {/* 種類によって出す欄が変わるので、いちばん上に置く */}
        <TypeField id={f("type")} value={values.type} error={errors.type} onSelect={selectType} />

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
          hint="1〜10000 の整数"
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
              hint="日本時間で入力してください"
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
                min={closesAtMin}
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
              hint="1〜500 の整数"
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
          <Button type="submit" aria-disabled={submit.status === "loading"}>
            {submit.status === "loading" ? "投稿中…" : "投稿"}
          </Button>
        </div>
      </form>
    </>
  );
}
