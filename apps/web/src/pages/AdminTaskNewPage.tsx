import {
  type CreateTaskInput,
  createTaskSchema,
  TASK_STATUSES,
  type TaskStatus,
} from "@app/shared";
import { type FormEvent, type ReactNode, useEffect, useId, useState } from "react";
import { client } from "../api";
import { Button, ButtonLink, focusRing } from "../components/Button";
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
  capacity: string;
  /** <input type="datetime-local"> の値（端末の時刻。例: 2026-12-31T18:00） */
  closesAt: string;
};

const emptyValues: FormValues = {
  title: "",
  description: "",
  rewardPoints: "",
  status: "open",
  capacity: "",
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

/** 空欄は null、それ以外は数値にする。数字でなければ NaN になり、スキーマのエラーとして出る */
function toNumberOrNull(value: string): number | null {
  const trimmed = value.trim();
  return trimmed === "" ? null : Number(trimmed);
}

/** 入力欄の値を、API に送る形に直す */
function toInput(values: FormValues): Record<FieldName, unknown> {
  return {
    title: values.title,
    description: values.description,
    // 必須の項目なので、空欄は null ではなく undefined にして「数値で入力してください」を出す
    rewardPoints: toNumberOrNull(values.rewardPoints) ?? undefined,
    status: values.status,
    capacity: toNumberOrNull(values.capacity),
    // 端末の時刻として解釈し、UTC のミリ秒付き ISO 8601 にする
    closesAt: values.closesAt === "" ? null : new Date(values.closesAt).toISOString(),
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

/** 入力欄に付ける aria 属性。補足とエラーを読み上げソフトにも伝える */
function describedBy(id: string, hint: boolean, error: string | undefined) {
  const ids = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return { "aria-describedby": ids || undefined, "aria-invalid": error ? true : undefined };
}

export function AdminTaskNewPage() {
  const id = useId();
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

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // 送信中にもう一度押されても、重ねて作らない
    if (submit.status === "loading") return;

    const parsed = createTaskSchema.safeParse(toInput(values));
    if (!parsed.success) {
      setErrors(toFieldErrors(parsed.error.issues));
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
      if (status === 401 || status === 403) {
        setSubmit({
          status: "error",
          message: "タスクを作る権限がありません。ログインし直してください。",
        });
        return;
      }
      throw new Error(`API が ${res.status} を返しました`);
    } catch (e) {
      setSubmit({ status: "error", message: e instanceof Error ? e.message : String(e) });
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

          <Field
            id={f("capacity")}
            label="定員"
            hint="1〜500 の整数。空欄にすると定員なしになります"
            error={errors.capacity}
          >
            <input
              id={f("capacity")}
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
          </Field>

          <Field
            id={f("closesAt")}
            label="締め切り日時"
            hint="空欄にすると無期限になります"
            error={errors.closesAt}
          >
            <input
              id={f("closesAt")}
              type="datetime-local"
              value={values.closesAt}
              onChange={(e) => update("closesAt", e.target.value)}
              className={`${inputClass} max-w-72 ${borderFor(errors.closesAt)}`}
              {...describedBy(f("closesAt"), true, errors.closesAt)}
            />
          </Field>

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
              {submit.status === "loading" ? "作成中…" : "タスクを作成する"}
            </Button>
            <ButtonLink to="/admin" variant="text">
              運営画面のホームへ戻る
            </ButtonLink>
          </div>
        </form>
      </Card>
    </>
  );
}
