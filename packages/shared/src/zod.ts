import { z } from "zod";

// zod は、速く検証するために new Function が使えるかを試す。画面の CSP（apps/web/public/_headers）は
// eval を許していないので、試すたびにブラウザが CSP 違反として報告する。試さずに eval なしで検証させる。
// オブジェクトのスキーマは作った時点でこの設定を読むので、スキーマを作るファイル（index.ts・text.ts・quiz.ts）は
// zod をここから import する（どのファイルが先に読まれても、スキーマを作る前に設定が効く）
z.config({ jitless: true });

export { z };
