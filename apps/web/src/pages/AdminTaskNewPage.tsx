import {
  type CreateTaskInput,
  createTaskSchema,
  TASK_STATUSES,
  type TaskStatus,
} from "@app/shared";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { client } from "../api";
import { Button, focusRing } from "../components/Button";
import { Card } from "../components/Card";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";

// 運営がタスクを新しく作るページ（/admin/tasks/new）。
// 入力の決まりは API と同じ createTaskSchema で先に確かめ、API が返したエラーも同じ形で項目の下に出す。

type FieldName = keyof CreateTaskInput;

/** 入力欄の中身。input の値はすべて文字列なので、送る直前に数値や日時に直す */
type FormValues = {
  title: string;
  description: string;
  rewardPoints: string;
  status: TaskStatus;
  /** 定員の「あり / なし」。「なし」なら capacity の中身に関係なく null を送る */
  hasCapacity: boolean;
  capacity: string;
  /** 締め切りの「あり / なし」。「なし」なら closesAt の中身に関係なく null を送る */
  hasClosesAt: boolean;
  /** <input type="datetime-local"> の値（日本時間。例: 2026-12-31T18:00） */
  closesAt: string;
};

const emptyValues: FormValues = {
  title: "",
  description: "",
  rewardPoints: "",
  status: "open",
  hasCapacity: false,
  capacity: "",
  hasClosesAt: false,
  closesAt: "",
};

const statusLabels: Record<TaskStatus, string> = {
  open: "募集中（open）",
  closed: "募集しない（closed）",
};

type FieldErrors = Partial<Record<FieldName, string>>;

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
function toInput(values: FormValues): Record<FieldName, unknown> {
  return {
    title: values.title,
    description: values.description,
    rewardPoints: toNumber(values.rewardPoints),
    status: values.status,
    capacity: values.hasCapacity ? toNumber(values.capacity) : null,
    closesAt: values.hasClosesAt ? jstToUtcIso(values.closesAt) : null,
  };
}

/** zod のエラー一覧から、項目ごとに最初の 1 つを取り出す */
function toFieldErrors(
  issues: readonly { path: readonly unknown[]; message: string }[],
): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const name = issue.path[0];
    if (typeof name === "string" && name in emptyValues && !errors[name as FieldName]) {
      errors[name as FieldName] = issue.message;
    }
  }
  return errors;
}

const inputClass = `w-full rounded-8 border bg-white px-4 py-3 text-std-16N-170 text-solid-gray-800 ${focusRing}`;

function borderFor(error: string | undefined) {
  return error ? "border-error-1" : "border-solid-gray-600 hover:border-black";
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
      <label htmlFor={id} className="text-std-16B-170 text-solid-gray-900">
        {label}
        <span
          className={`ml-2 text-oln-14B-100 ${required ? "text-error-1" : "text-solid-gray-600"}`}
        >
          {required ? "※必須" : "任意"}
        </span>
      </label>
      {hint && (
        <p id={`${id}-hint`} className="text-std-16N-170 text-solid-gray-600">
          {hint}
        </p>
      )}
      {children}
      {error && (
        <p id={`${id}-error`} className="text-std-16N-170 text-error-1">
          ＊{error}
        </p>
      )}
    </div>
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
      <legend className="text-std-16B-170 text-solid-gray-900">{label}</legend>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {[false, true].map((value) => (
          <label key={String(value)} className="flex items-center gap-2 text-std-16N-170">
            <input
              type="radio"
              name={`${id}-enabled`}
              checked={enabled === value}
              onChange={() => onToggle(value)}
              className={`size-6 accent-key-900 ${focusRing}`}
            />
            {value ? "あり" : "なし"}
          </label>
        ))}
      </div>
      {enabled && (
        <>
          <p id={`${id}-hint`} className="text-std-16N-170 text-solid-gray-600">
            {hint}
          </p>
          {children}
          {error && (
            <p id={`${id}-error`} className="text-std-16N-170 text-error-1">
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
    setErrors((prev) => ({ ...prev, [name]: undefined }));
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
      const fieldErrors = toFieldErrors(parsed.error.issues);
      // 「あり」なのに空欄（または入力の途中）のときは、何をすればよいかが伝わる文にする
      if (values.hasCapacity && values.capacity === "") {
        fieldErrors.capacity = "定員を整数で入力してください";
      }
      if (values.hasClosesAt && values.closesAt === "") {
        fieldErrors.closesAt = "締め切りの日付と時刻を入力してください";
      }
      setErrors(fieldErrors);
      setSubmit({ status: "error", message: "入力内容を確認してください。" });
      return;
    }

    setErrors({});
    setSubmit({ status: "loading" });
    try {
      const res = await client.api.admin.tasks.$post({ json: parsed.data });
      if (res.status === 201) {
        const task = await res.json();
        setValues(emptyValues);
        setSubmit({ status: "ok", title: task.title });
        return;
      }
      if (res.status === 400) {
        const body = await res.json();
        if ("issues" in body) setErrors(toFieldErrors(body.issues));
        setSubmit({ status: "error", message: "入力内容を確認してください。" });
        return;
      }
      // 権限チェック（requireAdmin）で弾かれたときは、型に出てこない 401 / 403 が返る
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
      setSubmit({ status: "error", message: "処理に失敗しました。もう一度お試しください" });
    }
  }

  const f = (name: FieldName) => `${id}-${name}`;

  return (
    <>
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

      <Card title="タスクの内容">
        <form noValidate onSubmit={onSubmit} className="flex w-full flex-col gap-6">
          <Field id={f("title")} label="タイトル" required hint="50文字以内" error={errors.title}>
            <input
              id={f("title")}
              type="text"
              maxLength={50}
              value={values.title}
              onChange={(e) => update("title", e.target.value)}
              className={`${inputClass} ${borderFor(errors.title)}`}
              {...describedBy(f("title"), true, errors.title)}
            />
          </Field>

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
              maxLength={3000}
              value={values.description}
              onChange={(e) => update("description", e.target.value)}
              className={`${inputClass} ${borderFor(errors.description)}`}
              {...describedBy(f("description"), true, errors.description)}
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

          <OptionalField
            id={f("capacity")}
            label="定員"
            hint="1〜500 の整数"
            error={errors.capacity}
            enabled={values.hasCapacity}
            onToggle={(enabled) => {
              update("hasCapacity", enabled);
              setErrors((prev) => ({ ...prev, capacity: undefined }));
            }}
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

          <OptionalField
            id={f("closesAt")}
            label="締め切り日時"
            hint="日本時間で入力してください"
            error={errors.closesAt}
            enabled={values.hasClosesAt}
            onToggle={(enabled) => {
              update("hasClosesAt", enabled);
              setErrors((prev) => ({ ...prev, closesAt: undefined }));
            }}
          >
            <input
              id={f("closesAt")}
              aria-label="締め切り日時"
              type="datetime-local"
              value={values.closesAt}
              onChange={(e) => update("closesAt", e.target.value)}
              className={`${inputClass} max-w-72 ${borderFor(errors.closesAt)}`}
              {...describedBy(f("closesAt"), true, errors.closesAt)}
            />
          </OptionalField>

          <fieldset
            className="flex flex-col gap-2"
            {...describedBy(f("status"), false, errors.status)}
          >
            <legend className="text-std-16B-170 text-solid-gray-900">
              状態<span className="ml-2 text-oln-14B-100 text-error-1">※必須</span>
            </legend>
            {TASK_STATUSES.map((status) => (
              <label key={status} className="flex items-center gap-2 text-std-16N-170">
                <input
                  type="radio"
                  name={f("status")}
                  value={status}
                  checked={values.status === status}
                  onChange={() => update("status", status)}
                  className={`size-6 accent-key-900 ${focusRing}`}
                />
                {statusLabels[status]}
              </label>
            ))}
            {errors.status && (
              <p id={`${f("status")}-error`} className="text-std-16N-170 text-error-1">
                ＊{errors.status}
              </p>
            )}
          </fieldset>

          <div className="flex flex-wrap items-center gap-4">
            <Button type="submit" aria-disabled={submit.status === "loading"}>
              {submit.status === "loading" ? "投稿中…" : "投稿"}
            </Button>
            <Button variant="text" onClick={goBack}>
              戻る
            </Button>
          </div>
        </form>
      </Card>
    </>
  );
}
