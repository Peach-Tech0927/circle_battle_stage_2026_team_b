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
