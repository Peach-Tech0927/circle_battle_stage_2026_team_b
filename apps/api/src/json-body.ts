import { validator } from "hono/validator";

// JSON の本文を検証する道具。タスクの作成・編集（tasks/admin-routes.ts の taskJson）と、
// 本文が任意の非承認（tasks/admin-approval-routes.ts）で使う。

/** 400 で返すエラー 1 件。zod の issue のうち、画面が項目ごとのエラーを出すのに使う部分 */
export type InputIssue = { code: string; path: PropertyKey[]; message: string };

/** zod のスキーマのうち、ここで使う部分。api は zod に直接依存しないので、形だけで受け取る */
export type Parser<T> = {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: InputIssue[] } };
};

/**
 * JSON として読む Content-Type か。hono の validator と同じ判定（application/json と application/◯◯+json。charset などの付加は無視）。
 * これに当たらない本文を、validator は読まずに {} として渡してくる
 */
export function isJsonContentType(contentType: string | undefined): boolean {
  const mediaType = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return /^application\/([\w.-]+\+)?json$/.test(mediaType);
}

/**
 * 本文が任意の操作の検証。本文がなければ {} として検証する（本文を送らない、いままでの呼び出しをそのまま通す）。
 * 本文があるのに Content-Type が JSON でなければ 415（validator は読まずに {} を渡してくるので、送った中身が黙って捨てられるのを防ぐ）。
 * JSON として読めない本文は、validator が投げて index.ts の onError が 400 invalid_json にする。
 * 検証に失敗したら、taskJson と同じ 400 invalid_input（issues つき）。本文の大きさの上限（jsonBodyLimit）は、これより前に付ける
 */
export const optionalJson = <T>(schema: Parser<T>) =>
  validator("json", async (value, c) => {
    let input: unknown = value;
    if (!isJsonContentType(c.req.header("Content-Type"))) {
      if ((await c.req.text()) !== "") {
        return c.json({ ok: false, error: "unsupported_media_type" }, 415);
      }
      input = {};
    }
    const result = schema.safeParse(input);
    if (!result.success) {
      return c.json({ ok: false, error: "invalid_input", issues: result.error.issues }, 400);
    }
    return result.data;
  });
