import { validator } from "hono/validator";

// JSON の本文の検証。タスクの作成・編集（tasks/admin-routes.ts）にあったものを、デバイスと出会いの API でも使うためにここへ移した。
// 付け方は jsonBodyLimit → jsonInput(schema) → ハンドラの順（本文の上限は、本文を読む前に効かないと意味がないため）

/** 400 で返すエラー 1 件。zod の issue のうち、画面が項目ごとのエラーを出すのに使う部分 */
type InputIssue = { code: string; path: PropertyKey[]; message: string };

/** zod のスキーマのうち、ここで使う部分。api は zod に直接依存しないので、形だけで受け取る */
type Parser<T> = {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: InputIssue[] } };
};

/**
 * JSON として読む Content-Type か。hono の validator と同じ判定（application/json と application/◯◯+json。charset などの付加は無視）。
 * これに当たらない本文を、validator は読まずに {} として渡してくる
 */
function isJsonContentType(contentType: string | undefined): boolean {
  const mediaType = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return /^application\/([\w.-]+\+)?json$/.test(mediaType);
}

/**
 * 本文を検証し、RPC クライアントにも入力の型を伝える。
 * Content-Type が JSON でなければ 415 で断る（{} として検証すると、全項目が未入力のエラーになって原因が分かりにくいため）。
 * 本文のない POST・DELETE を落とさないよう、アプリ全体ではなく本文を受けるルートにだけ掛ける
 */
export const jsonInput = <T>(schema: Parser<T>) =>
  validator("json", (value, c) => {
    if (!isJsonContentType(c.req.header("Content-Type"))) {
      return c.json({ ok: false, error: "unsupported_media_type" }, 415);
    }
    const result = schema.safeParse(value);

    if (!result.success) {
      return c.json(
        {
          ok: false,
          error: "invalid_input",
          issues: result.error.issues,
        },
        400,
      );
    }
    return result.data;
  });
