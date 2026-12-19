import { validator } from "hono/validator";
import { isJsonContentType, type Parser } from "./json-body";

// 本文が必須の操作の、JSON の本文の検証。タスクの作成・編集（tasks/admin-routes.ts）にあった taskJson を、
// お知らせの作成・編集（notifications/admin-routes.ts、#61）でも使うためにここへ移した。
// 本文が任意の操作（非承認）は json-body.ts の optionalJson を使う。
// 付け方は jsonBodyLimit → jsonInput(schema) → ハンドラの順（本文の上限は、本文を読む前に効かないと意味がないため）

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
