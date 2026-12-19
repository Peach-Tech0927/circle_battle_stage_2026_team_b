import {
  detectSubmissionImageType,
  editSubmissionBodySchema,
  editSubmissionFormSchema,
  SUBMISSION_IMAGE_SIGNATURE_BYTES,
  submitBodySchema,
  submitFormSchema,
} from "@app/shared";
import type { Context, MiddlewareHandler } from "hono";
import { isMultipartContentType } from "../body-limit";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";
import { type InputIssue, optionalJson } from "../json-body";
import type { NewImage } from "./submission-images";

// 判定の依頼（POST）と修正（PUT）の本文の検証（#75）。サイトで提出するタスクの画像（PR 2）を送るため、
// JSON（PR 1 の形。画像なし）に加えて multipart/form-data も受け取る。
//   JSON       … PR 1 と同じ検証（POST は optionalJson、PUT は jsonInput）をそのまま使う。添付してある画像は変えない
//   multipart  … フォームの値をまとめ直して共有のスキーマ（submitFormSchema・editSubmissionFormSchema）で確かめ、
//                画像の種類をファイルの先頭のバイトで見分ける（申告された Content-Type と拡張子は信じない）
// 本文の大きさの上限は、これより前の submissionBodyLimit で確かめる（multipart は 16MB、JSON は 64KB）。
// 検証した値は c.req.valid("form") で受け取る。RPC クライアント（hc）には、json と form のどちらかを渡せる型にする
// （どちらも任意にしてあるので、Discord で提出するタスクの判定の依頼は本文なしで呼べる）

/** 検証したあとの入力 */
export type SubmissionInput = {
  /** 提出する内容。POST の本文なしでは undefined */
  body?: string;
  /** 新しく添付する画像（種類を見分けたもの） */
  images: NewImage[];
  /** 残す画像の ID。JSON で送られたとき（画像を変えない）は undefined */
  keepImageIds?: string[];
  /** 修正で、直し始めたときに読んだ版。multipart の PUT だけ */
  revision?: number;
};

/** hc に見せるフォームの値。File を複数送るときは配列にする */
type ImageFields = { images?: File | File[]; keepImageIds?: string | string[] };
type SubmitIn = { json?: { body?: string }; form?: { body?: string } & ImageFields };
type EditIn = { json?: { body: string }; form?: { body: string; revision: string } & ImageFields };

type Mode = "submit" | "edit";
type Input<M extends Mode> = M extends "submit" ? SubmitIn : EditIn;

/** 400 invalid_input（jsonInput と同じ形） */
function invalidInput(c: Context<AppEnv>, issues: InputIssue[]) {
  return c.json({ ok: false as const, error: "invalid_input" as const, issues }, 400);
}

/** JSON の本文。PR 1 と同じ検証の道具を通し、検証済みの値を受け取る */
async function fromJson(c: Context<AppEnv>, mode: Mode): Promise<SubmissionInput | Response> {
  const check =
    mode === "submit" ? optionalJson(submitBodySchema) : jsonInput(editSubmissionBodySchema);
  let value: { body?: string } | undefined;
  // 検証に失敗すると、道具が 400・415 の応答を返す（JSON として読めなければ例外になり、onError が 400 invalid_json にする）
  const response = await check(c, async () => {
    value = c.req.valid("json" as never) as { body?: string };
  });
  if (response instanceof Response) return response;
  return { body: value?.body, images: [] };
}

/**
 * フォームの値を、スキーマが受け取る形にまとめ直す。images と keepImageIds は 1 つでも配列にし、
 * ほかの欄は同じ名前が複数あれば配列のまま渡す（スキーマが「文字列ではない」として断る）
 */
function normalizeForm(form: Record<string, unknown>): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(form)) {
    value[key] =
      (key === "images" || key === "keepImageIds") && !Array.isArray(field) ? [field] : field;
  }
  return value;
}

/** multipart の本文 */
async function fromForm(c: Context<AppEnv>, mode: Mode): Promise<SubmissionInput | Response> {
  let form: Record<string, unknown>;
  try {
    form = await c.req.parseBody({ all: true });
  } catch {
    return invalidInput(c, [
      { code: "custom", path: [], message: "フォームの本文を読み取れませんでした" },
    ]);
  }
  const value = normalizeForm(form);
  const parsed =
    mode === "submit"
      ? submitFormSchema.safeParse(value)
      : editSubmissionFormSchema.safeParse(value);
  if (!parsed.success) return invalidInput(c, parsed.error.issues);

  // 種類は先頭のバイトで見分け、保存する Content-Type もその結果から決める
  const images: NewImage[] = [];
  const issues: InputIssue[] = [];
  // スキーマ（z.file）がファイルであることを確かめている。共有のスキーマの File の型は環境に依らない最小の形なので、ここで Workers の File として扱う
  const files = parsed.data.images as unknown as File[];
  for (const [i, file] of files.entries()) {
    const head = new Uint8Array(
      await file.slice(0, SUBMISSION_IMAGE_SIGNATURE_BYTES).arrayBuffer(),
    );
    const contentType = detectSubmissionImageType(head);
    if (!contentType) {
      issues.push({
        code: "custom",
        path: ["images", i],
        message: "添付できる画像は JPEG・PNG・WebP だけです",
      });
      continue;
    }
    images.push({ file, contentType, byteSize: file.size });
  }
  if (issues.length > 0) return invalidInput(c, issues);

  return {
    body: parsed.data.body,
    images,
    keepImageIds: parsed.data.keepImageIds,
    revision:
      "revision" in parsed.data && typeof parsed.data.revision === "number"
        ? parsed.data.revision
        : undefined,
  };
}

/**
 * 判定の依頼（"submit"）・修正（"edit"）の本文の検証。submissionBodyLimit のあとに付ける
 */
export function submissionInput<M extends Mode>(
  mode: M,
): MiddlewareHandler<AppEnv, string, { in: Input<M>; out: { form: SubmissionInput } }> {
  return async (c, next) => {
    const input = isMultipartContentType(c.req.header("Content-Type"))
      ? await fromForm(c, mode)
      : await fromJson(c, mode);
    if (input instanceof Response) return input;
    c.req.addValidatedData("form", input);
    await next();
  };
}
