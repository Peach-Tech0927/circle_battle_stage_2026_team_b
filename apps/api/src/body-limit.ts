import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";

/**
 * 受け取る本文の上限（バイト）。タスクの説明（3000 文字）をすべて \uXXXX で送っても 18KB ほどなので、
 * 正しい入力が当たることはない
 */
export const MAX_BODY_BYTES = 64 * 1024;

/**
 * 本文の大きさの上限。本文を読むルート（validator("json") など）の前に置く。
 * 超えたら 413 を JSON で返す（hono の既定はテキストの応答なので、ほかのエラーと形をそろえる）
 */
export const jsonBodyLimit = bodyLimit({
  maxSize: MAX_BODY_BYTES,
  onError: (c) => c.json({ ok: false as const, error: "payload_too_large" as const }, 413),
});

/**
 * 画像つきの提出（#75）で受け取る本文の上限（バイト）。画像 3 枚（1 枚 5MB まで）と本文、フォームの区切りが入る大きさにする。
 * 判定の依頼（POST）と修正（PUT）の 2 つのルートの multipart のときだけ使う
 */
export const SUBMISSION_MAX_BODY_BYTES = 16 * 1024 * 1024;

/** multipart/form-data の Content-Type か（boundary などの付加は無視） */
export function isMultipartContentType(contentType: string | undefined): boolean {
  return (contentType ?? "").split(";")[0]?.trim().toLowerCase() === "multipart/form-data";
}

const multipartBodyLimit = bodyLimit({
  maxSize: SUBMISSION_MAX_BODY_BYTES,
  onError: (c) => c.json({ ok: false as const, error: "payload_too_large" as const }, 413),
});

/**
 * 判定の依頼と修正の本文の大きさの上限。multipart（画像つき）なら 16MB、それ以外（JSON）はほかのルートと同じ 64KB。
 * 本文を読む submissionInput より前に置く
 */
export const submissionBodyLimit: MiddlewareHandler = (c, next) =>
  isMultipartContentType(c.req.header("Content-Type"))
    ? multipartBodyLimit(c, next)
    : jsonBodyLimit(c, next);
