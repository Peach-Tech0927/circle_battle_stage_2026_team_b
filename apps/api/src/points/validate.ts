import { pointPageQuerySchema } from "@app/shared";
import { validator } from "hono/validator";
import { type Cursor, decodeCursor } from "./queries";

/** zod のスキーマのうち、ここで使う部分。api は zod に直接依存しないので、形だけで受け取る */
type Parser<T> = {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
};

/**
 * クエリを検証し、RPC クライアントにもクエリの型を伝える。
 * 形が違えば error に渡した名前で 400 を返す（不正なカーソルなら invalid_cursor など）
 */
export const validQuery = <T>(schema: Parser<T>, error: string) =>
  validator("query", (value, c) => {
    const result = schema.safeParse(value);
    if (!result.success) return c.json({ ok: false as const, error }, 400);
    return result.data;
  });

/** 続きを取る API のクエリ（cursor）の検証 */
export const validPageQuery = validQuery(pointPageQuerySchema, "invalid_cursor");

/** 検証済みのクエリからカーソルを取り出す。省略されていれば最初のページ */
export const cursorOf = (query: { cursor?: string }): Cursor | undefined =>
  query.cursor === undefined ? undefined : decodeCursor(query.cursor);
