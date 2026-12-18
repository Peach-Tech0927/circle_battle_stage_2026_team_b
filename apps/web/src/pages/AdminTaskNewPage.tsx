import {
  CREATABLE_TASK_TYPES,
  type CreatableTaskType,
  type CreateTaskInput,
  TASK_TYPE_LABELS,
  createTaskSchema,
} from "@app/shared";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { client } from "../api";
import { Button, focusRing } from "../components/Button";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";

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

type Submit =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; title: string }
  | { status: "error"; message: string };

/** 空欄は undefined、それ以外は数値にする。どちらもおかしな値ならスキーマのエラーになる */
function toNumber(value: string): number | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : Number(trimmed);
}

/** 日本時間の入力値を、UTC のミリ秒付き ISO 8601 にする。端末のタイムゾーンには左右されない */
function jstToUtcIso(value: string): string | undefined {
  const date = new Date(`${value}+09:00`);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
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
    rewardPoints: toNumber(values.rewardPoints),
    // 予約して公開する機能はないので、作った時点で募集中にする
    status: "open",
    capacity: limited && values.hasCapacity ? toNumber(values.capacity) : null,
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
  return error ? "border-2 border-red-700" : "border-sand-300 hover:border-sand-500";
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
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string;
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
  options,
  selected,
  onSelect,
  invalid,
}: {
  name: string;
  options: readonly { value: T; label: string }[];
  /** 選ばれている値。まだ何も選んでいなければ undefined */
  selected: T | undefined;
  onSelect: (value: T) => void;
  invalid?: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-2">
      {options.map((option) => (
        <label key={option.label} className="flex min-h-11 cursor-pointer items-center gap-2">
          <input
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

/** 入力欄に付ける aria 属性。補足とエラーを読み上げソフトにも伝える */
function describedBy(id: string, hint: boolean, error: string | undefined) {
  const ids = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return { "aria-describedby": ids || undefined, "aria-invalid": error ? true : undefined };
}

export function AdminTaskNewPage() {
  const id = useId();
  const navigate = useNavigate();
  const location = useLocation();
  const [values, setValues] = useState<FormValues>(emptyValues);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submit, setSubmit] = useState<Submit>({ status: "idle" });

  // 結果の表示はフォームより上にあるので、出たら見える位置まで戻す
  useEffect(() => {
    if (submit.status === "ok" || submit.status === "error")
      window.scrollTo({ top: 0, behavior: "smooth" });
  }, [submit]);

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

  function goBack() {
    // URL を直接開いたときは戻る先がないので、ホームへ移る
    if (location.key === "default") navigate("/");
    else navigate(-1);
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // 送信中にもう一度押されても、重ねて作らない
    if (submit.status === "loading") return;

    const parsed = createTaskSchema.safeParse(toInput(values));
    if (!parsed.success) {
      const { errors: fieldErrors, hasOther } = toFieldErrors(parsed.error.issues);
      // 「あり」なのに空欄（または入力の途中）のときは、何をすればよいかが伝わる文にする
      // 成長タスクでは欄を隠しているので、隠れた欄にエラーを残さない
      const limited = values.type !== "growth";
      if (limited && values.hasCapacity && values.capacity === "") {
        fieldErrors.capacity = "定員を整数で入力してください";
      }
      if (limited && values.hasClosesAt && values.closesAt === "") {
        fieldErrors.closesAt = "締め切りの日付と時刻を入力してください";
      }
      setErrors(fieldErrors);
      setSubmit({ status: "error", message: hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE });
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
        setSubmit({ status: "ok", title: task.title });
        return;
      }
      if (res.status === 400) {
        const body = await res.json();
        if (!("issues" in body)) throw new Error("API が 400 を返しました（issues なし）");
        const { errors: fieldErrors, hasOther } = toFieldErrors(body.issues);
        if (hasOther) console.error("入力欄に結び付かないエラーが返りました", body.issues);
        setErrors(fieldErrors);
        setSubmit({ status: "error", message: hasOther ? FAILED_MESSAGE : INVALID_INPUT_MESSAGE });
        return;
      }
      // 権限チェック（requireAdmin）が返す 403 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 401) {
        setSubmit({ status: "error", message: "ログインしてください" });
        return;
      }
      if (status === 403) {
        setSubmit({ status: "error", message: "この操作は運営のみ利用できます" });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error("タスクの作成に失敗しました", e);
      setSubmit({ status: "error", message: FAILED_MESSAGE });
    }
  }

  const f = (name: FieldName) => `${id}-${name}`;

  return (
    <>
      <div>
        <Button variant="text" size="sm" onClick={goBack} className="-ml-3">
          <span aria-hidden="true">←</span>
          戻る
        </Button>
      </div>

      <PageTitle title="タスクを作成">メンバーが取り組むタスクを新しく作ります。</PageTitle>

      {submit.status === "ok" && (
        <Notice kind="success" title="タスクを作成しました">
          「{submit.title}」を作成しました。続けて別のタスクを作ることもできます。
        </Notice>
      )}
      {submit.status === "error" && (
        <Notice kind="error" title="タスクを作成できませんでした">
          {submit.message}
        </Notice>
      )}

      <form
        noValidate
        onSubmit={onSubmit}
        className="flex w-full flex-col gap-6 rounded-3xl bg-white p-5 shadow-soft sm:p-7"
      >
        {/* 種類によって出す欄が変わるので、いちばん上に置く */}
        <TypeField id={f("type")} value={values.type} error={errors.type} onSelect={selectType} />

        <Field id={f("title")} label="タイトル" required hint="50文字以内" error={errors.title}>
          <input
            id={f("title")}
            type="text"
            value={values.title}
            onChange={(e) => update("title", e.target.value)}
            className={`${inputClass} ${borderFor(errors.title)}`}
            {...describedBy(f("title"), true, errors.title)}
          />
        </Field>

        <Field
          id={f("rewardPoints")}
          label="ポイント"
          required
          hint="1〜10000 の整数"
          error={errors.rewardPoints}
        >
          <input
            id={f("rewardPoints")}
            type="number"
            inputMode="numeric"
            min={1}
            max={10000}
            step={1}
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
              onToggle={(enabled) => update("hasClosesAt", enabled)}
            >
              <input
                id={f("closesAt")}
                aria-label="締め切り日時"
                type="datetime-local"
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
                type="number"
                inputMode="numeric"
                min={1}
                max={500}
                step={1}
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
          hint="3000文字以内"
          error={errors.description}
        >
          <textarea
            id={f("description")}
            rows={6}
            value={values.description}
            onChange={(e) => update("description", e.target.value)}
            className={`${inputClass} ${borderFor(errors.description)}`}
            {...describedBy(f("description"), true, errors.description)}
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
