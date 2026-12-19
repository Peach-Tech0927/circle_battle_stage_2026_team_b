---
name: hono-patterns
description: "apps/api（Hono + Cloudflare Workers + D1/drizzle）の API を実装・レビューするときの主担当のスキル。ルートの置き場所、middleware、応答とステータスコードの形、hc での型の共有と param の扱い、D1 の batch と条件付き書き込み、外部への fetch、API のテストの書き方と、既存の部品をまとめている。「API を足して」「エンドポイントを作って」「ルートを追加」「運営用の API」「D1 に書き込む処理」「409 を返す」「API のテストを書いて」「この API をレビューして」と頼まれたときや、apps/api/src を書く・直す・レビューするときは、小さな修正でも先にこのスキルを読むこと。画面の実装は react-patterns、入力の決まりの点検は validation-checks、安全面の点検は security-checks を使う。"
---

# hono-patterns

このリポジトリの API（`apps/api`）を書くときの決まりと、すでにある部品の使い方。
一般的な Hono / Workers の作法と、このリポジトリで実際に決めているやり方の両方を書く。
既存の部品で済むときは新しく作らない。似た処理を見つけたら、まずそれを使う。

入力の検証で「何を確かめるか」（長さ・日付・Unicode・境界値など）は **validation-checks** スキルに分けてある。
このスキルは「どう組み立てるか」を扱う。

## 全体の形

```
apps/web/worker/index.ts      Worker の入口。@app/api の app を export するだけ（処理は書かない）
apps/web/src/api.ts           hc<AppType>("/") の client と、失敗の扱い（responseError・failureOf）
apps/web/src/ids.ts           URL から来た ID の形を確かめる isId
apps/web/public/_headers      画面と静的ファイルのセキュリティヘッダー（/api には効かない）
apps/api/src/index.ts         app・api・adminRoutes を組み立て、onError、/api/* の secureHeaders と 404 を置く。AppType を export
apps/api/src/body-limit.ts    本文の大きさの上限 jsonBodyLimit（64KB、超えたら 413）
apps/api/src/list-limit.ts    ページ分けをしない一覧の件数の上限。LIST_READ_LIMIT（上限 + 1）で読み、limitList で { items, truncated } に切る
apps/api/src/env.ts           Bindings（D1 と秘密情報）と AppEnv（c.var.user）
apps/api/src/auth/            ログイン（routes.ts）、セッションと middleware（session.ts）、乱数とハッシュ（crypto.ts）
apps/api/src/tasks/           タスク・参加・承認のルートと、その SQL（participation.ts、member-tasks.ts など）
apps/api/src/points/          台帳を読む問い合わせ（queries.ts）、クエリの検証（validate.ts）、週の境界（week.ts）
apps/api/src/users/           /api/me と /api/users
apps/api/src/discord/notify.ts  Discord の Webhook への送信と runAfterResponse
apps/api/src/db/schema.ts     drizzle の表定義と CHECK
packages/shared/src/index.ts  画面と API で共有する zod スキーマ・型・定数
```

画面と API は 1 つの Worker で動く。`/api/*` は Worker が先に処理する（`apps/web/wrangler.jsonc` の `run_worker_first`）。

## 1. ルートの置き場所

- 機能ごとのフォルダに `routes.ts`（HTTP の受け口）を置き、SQL や状態遷移はとなりのファイルに分ける。例: `tasks/routes.ts` は HTTP だけを扱い、条件付き書き込みは `tasks/participation.ts` の `join`・`transition` にある。分けるのは、ロジックを HTTP なしでテストでき、別のルートからも使えるようにするため。
- 新しいルート群は `new Hono<AppEnv>()` で作って export し、`apps/api/src/index.ts` の `api` に `.route("/xxx", xxxRoutes)` でつなぐ。
- 運営だけの API は `index.ts` の `adminRoutes` に足す。`/api/admin/*` には `.use("/admin/*", requireAdmin)` が先にかかっているので、足すだけで運営チェックが付く。この `.use` はルートより上にないと効かない。行の順番を変えない。
- 「いま」は 1 リクエストで 1 回だけ `new Date().toISOString()` で取り、引数で下に渡す（`join(db, taskId, userId, now)`、`weekRange(new Date())`）。同じリクエストの中で時刻がずれず、テストでも時刻を固定できる。
- ID はサーバーで `crypto.randomUUID()` で作る。リクエストの本文から受け取らない。

## 2. 型: AppEnv と c.var.user

- `Hono<AppEnv>` を必ず付ける（`apps/api/src/env.ts`）。`c.env.DB` などのバインディングと `c.var.user` に型が付く。
- 秘密情報や設定を足すときは、`Bindings` に型を足し、`apps/web/.dev.vars.example` に空の行と説明を足す。テストの env にも影響するので `apps/api/test/env.d.ts` も確かめる。
- `c.var.user` は `loadUser` が入れる。未ログインなら `null`。`requireUser` のあとでも型の上では `null` がありうるので、次のどちらかで外す。
  - `tasks/routes.ts` の `userIdOf(c)`（ありえない状態なので throw → 500）
  - `const user = c.var.user; if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);`（points・users・承認のルート）
- `createdBy` や `adminId` のような「誰が操作したか」は、本文ではなく `c.var.user` から入れる。

## 3. middleware

すでにあるものを使う。自分で認証や Origin の確認、レート制限を書かない。レート制限の 2 つは `apps/api/src/rate-limit.ts`、ほかは `apps/api/src/auth/session.ts` にある。

| 名前             | すること                                                                                                                                                                                     | 付け方                                                      |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `sameOriginOnly` | GET/HEAD/OPTIONS 以外で、Origin が自分のサイトでなければ 403 `bad_origin`（CSRF 対策）                                                                                                       | `api` 全体に付け済み                                        |
| `loadUser`       | Cookie のセッションから `c.var.user` を入れる                                                                                                                                                | `api` 全体に付け済み                                        |
| `requireUser`    | 未ログインなら 401 `unauthorized`                                                                                                                                                            | ルート群の先頭で `.use(requireUser)`                        |
| `requireAdmin`   | 未ログイン 401、運営でなければ 403 `forbidden`。運営かどうかは毎回 DB の値で見る                                                                                                             | `/api/admin/*` に付け済み                                   |
| `authRateLimit`  | `/api/auth/login`・`/api/auth/callback` を別々に IP ごとに数え（`login:ip:…`・`callback:ip:…`）、超えたら `/login?login_error=rate_limited` へ戻す（戻りではログインの途中の Cookie を消す） | 2 つのパスに `loadUser` より前で付け済み                    |
| `writeRateLimit` | ログイン中の人の POST・PATCH・PUT・DELETE を人ごとに数え、超えたら 429 `rate_limited`（`Retry-After: 60`）。ログアウトと全端末ログアウトは数えない                                           | `api` 全体に、`requireAdmin` のあと・ルートより前で付け済み |

- 画面でボタンを隠すだけでは守れない。権限は必ず API で確かめる。
- 「本人の分しか操作できない」「運営は自分の分を承認できない」のような条件は、middleware ではなく書き込みの WHERE に入れる（`ne(progress.userId, adminId)` など）。確認と書き込みのあいだに状態が変わる隙をなくすため。
- 新しい middleware は `createMiddleware<AppEnv>` で作る。
- レート制限は Workers の Rate Limiting バインディング（`WRITE_RATE_LIMITER`・`AUTH_RATE_LIMITER`、`apps/web/wrangler.jsonc` の `ratelimits`）。新しい書き込みのルートは何もしなくても数えられる。未ログインの書き込みは数えない（ルートの 401 が先）。バインディングが無い環境（テスト）と、判定が例外を投げたときは素通し。制限を試すテストは `apps/api/test/rate-limit.test.ts` のように偽のバインディングを env に足す。

## 4. リクエストの検証

- スキーマは `packages/shared/src/index.ts` に zod で書き、画面と API の両方で同じものを使う。API 側にスキーマを別に書かない。
- `apps/api` は zod に直接依存していない。`hono/validator` の `validator` と、スキーマを形だけで受け取る `Parser<T>` 型で検証する。`@hono/zod-validator` を足したり、API で `z` を import したりしない（依存が増えるため）。
- 既存の部品:
  - 本文（JSON）: `apps/api/src/json-input.ts` の `jsonInput(schema)`（本文が必須の操作。タスクとお知らせの作成・編集で使う。本文が任意の操作は `json-body.ts` の `optionalJson`）。Content-Type が JSON でなければ 415、検証に失敗すると 400 `{ ok: false, error: "invalid_input", issues }`。`issues` は zod の issue のままで、画面が項目ごとのエラーに使う。
  - 本文の大きさ: `apps/api/src/body-limit.ts` の `jsonBodyLimit`。64KB（`MAX_BODY_BYTES`）を超える本文を 413 `{ ok: false, error: "payload_too_large" }` で断る（hono の `bodyLimit` の既定はテキストの応答なので、形をそろえてある）。
  - クエリ: `points/validate.ts` の `validQuery(schema, "invalid_xxx")` と `validPageQuery`（カーソル）。失敗すると 400 `{ ok: false, error }`。
  - ハンドラの中では `c.req.valid("json")` / `c.req.valid("query")` で検証済みの値を取る。こうするとクライアント（hc）にも入力の型が伝わる。
- 別のファイルで JSON の検証が要るときは、`jsonInput` か `optionalJson` を使い、同じものを新しく書かない。`Parser<T>`・`isJsonContentType` は `apps/api/src/json-body.ts` に移してある（`points/validate.ts` のクエリ用の `Parser<T>` は別にある）。
- 本文が要らない操作（判定依頼など）は、本文を受け取らない。
- 本文が任意の操作（非承認の理由 `{ reason }`）は、`json-body.ts` の `optionalJson(schema)` を使う。本文がなければ `{}` として検証し（本文なしの古い呼び出しを通す）、本文があるのに Content-Type が JSON でなければ 415、検証の失敗は 400 `invalid_input`。これも `jsonBodyLimit` のあとに付ける。
- **JSON の本文を受け取るルートは、`jsonBodyLimit` → `jsonInput(schema)` → ハンドラの順に付ける**（`.post("/", jsonBodyLimit, jsonInput(createTaskSchema), async (c) => …)`）。上限は本文を読む前に効かないと意味がないので、validator より前に置く。
- **415 の理由**: `validator("json")` は Content-Type が JSON でないと本文を読まず `{}` として検証する。そのため全項目が「必須」のエラーになり、原因が分かりにくい。`jsonInput` はその前に Content-Type を確かめ（`isJsonContentType`。`application/json` と `application/◯◯+json`、`charset` などは無視）、合わなければ 415 `unsupported_media_type` を返す。
- 415 の確認も `jsonBodyLimit` も、`api` 全体の middleware にはしない。承認・非承認・取り消し・ログアウトや、hc の `$post({ param })` のように本文も Content-Type もない POST が正しく使われているため。
- 別のファイルで JSON の本文を受けるときは、`jsonInput`（か `optionalJson`）を使い、415 の確認と `jsonBodyLimit` を落とさない。検証の観点の一覧は validation-checks スキルにある。

## 5. 応答とエラーの形

- 成功: 中身をそのまま返す。返す前に `packages/shared` の応答スキーマで `parse` する（例: `memberTaskListSchema.parse(limitList(rows))`、`rankingResponseSchema.parse({...})`）。`z.object` は知らない項目を落とすので、DB の余計な列がうっかり出ていくのも防げる。ただしスキーマにある項目は出ていくので、メンバー向けの応答スキーマは運営用のものから `extend` しない（`memberTaskSchema` は、`createdBy` を持つ `taskSchema` ではなく、土台の `taskBaseSchema` から書いてある。詳しくは security-checks の「情報を返しすぎない」）。
- ページ分けをしない一覧（タスク一覧・承認待ち・参加者・ランキング）は、件数に上限（`packages/shared` の `LIST_LIMIT`、200）を付ける。SQL は `.limit(LIST_READ_LIMIT)`（上限 + 1）で読み、`limitList(rows)` で `{ items, truncated }` に切って返す（`apps/api/src/list-limit.ts`）。上限で切った一覧から数や順位を求めない（定員と比べる人数は `participantCountSql`、本人の順位は `selectStanding` で、切る前の全体から求める）。一覧を新しく足すときも同じ形にする。
- 失敗: `return c.json({ ok: false, error: "snake_case" }, status)`。補足は同じ階層に足す（`issues`、`status`、`closedReasons`）。画面で `ok` や `error` の値で型を絞りたいときは `as const` を付けて、リテラルの型を確実に残す（`tasks/routes.ts` の `participationError`、`index.ts` の `ok: true as const`）。
- `throw new HTTPException(...)` は使わない。`index.ts` の `onError` は、JSON の読み取りの失敗（`invalid_json`）以外の `HTTPException` を `getResponse()` でそのまま返すので、`{ ok: false }` の形にならない。
- 予期しない例外は `onError` が 500 `internal_server_error` にする。DB の失敗を個別に捕まえるときも、ログには `console.error("〜に失敗しました", error)` を残し、利用者には決まった `error` だけを返す。例外の中身を応答に入れない。
- `/api/*` の知らないパスは、`index.ts` 末尾の `.all("/api/*", ...)` が JSON の 404 `not_found` を返す（`app.notFound` は使っていない）。
- 204 は `c.body(null, 204)`。

### ステータスコードの使い分け（実際に使っている error 名）

| コード    | いつ                                                                 | error の例                                                                                                                                                    |
| --------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 200 / 201 | 成功。作成は 201                                                     | —                                                                                                                                                             |
| 204       | 成功して返す本文がない（削除）                                       | —                                                                                                                                                             |
| 400       | 入力の形が違う                                                       | `invalid_input`（`issues` つき）、`invalid_json`、`invalid_period`、`invalid_cursor`                                                                          |
| 401       | 未ログイン・セッション切れ                                           | `unauthorized`                                                                                                                                                |
| 403       | ログイン済みだが権限がない                                           | `forbidden`、`bad_origin`、`own_progress`                                                                                                                     |
| 404       | 対象がない（URL の ID が見つからない）                               | `not_found`                                                                                                                                                   |
| 409       | 形は正しいが、いまの状態ではできない・同時に押されて負けた           | `invalid_state`、`invalid_transition`、`already_participating`、`not_recruiting`、`already_granted`、`already_reversed`、`has_point_entries`、`edit_conflict` |
| 413 / 415 | 本文が大きすぎる（`jsonBodyLimit`） / JSON 以外の本文（`jsonInput`） | `payload_too_large`、`unsupported_media_type`                                                                                                                 |
| 500       | サーバーの不具合                                                     | `internal_server_error`                                                                                                                                       |

- 400 と 409 を混ぜない。「入力を直せば通る」なら 400、「状態が変われば通る（やり直しても同じとは限らない）」なら 409。
- 新しい `error` 名を足したら、画面がそれをどう見せるかも決める。複数の画面で使う名前は `packages/shared` に定数で置く（`ADMIN_ACTION_ERRORS` のように）。

## 6. hc で型を共有する

- ルートは `new Hono<AppEnv>().use(...).get(...).post(...)` のように**メソッドチェーンで続けて書く**。`const r = new Hono(); r.get(...)` と文を分けると、`typeof` にルートが残らず hc から見えなくなる。
- `index.ts` で `export type AppType = typeof app;`。画面は `import type { AppType } from "@app/api"` で型だけを読む（`apps/web/src/api.ts`）。API のコードを画面のバンドルに入れないため、値として import しない。
- `c.json(body, status)` のステータスは数値リテラルで書く。hc はステータスごとに応答の型を分けるので、`res.status === 201` で絞れる。
- middleware が返す 401/403/429 はルートの型に出てこない。画面では `const status: number = res.status;` と広げてから比べる（`AdminTaskNewPage.tsx`、`UserPage.tsx`）。失敗は `apps/web/src/api.ts` の `responseError(status)` で例外にし、`failureOf` で 401・429（`rate_limited`）と通信の失敗を分ける。
- 画面で受け取った応答も、shared のスキーマで `parse` してから使う（`userProfileResponseSchema.parse(await res.json())`）。
- クエリは hc が `URLSearchParams` で組み立てるので、`query` には生の値を渡してよい。

### hc の `param` に渡す値

ほかのスキル（react-patterns・validation-checks・security-checks）は、この節を参照する。

hc は `param` の値をエンコードせず、そのまま URL に埋め込む（`hono/client` の `replaceUrlParam`）。画面の `useParams()` はデコード済みの値を返すので、`/users/..%2Ftasks` を開くと `../tasks` が `param` に入り、`fetch` が `..` を畳んで別の API（`/api/tasks`）を呼ぶ。POST や DELETE なら、別の資源への操作になる。次の 3 つを重ねて守る。

1. **URL から来た ID は、API を呼ぶ前に `apps/web/src/ids.ts` の `isId` で形を確かめる。** 英数字・`_`・`-` だけの 1〜64 文字（`/^[0-9A-Za-z_-]{1,64}$/`）でなければ、API を呼ばずに「見つかりません」にする（`TaskDetailPage`・`UserPage`・`AdminParticipantsPage` の外側の部品）。UUID に限らないのは、手元の D1 に入れたテスト用の ID（`test-member-1` など）も開けるようにするため。`.`・`/`・`%`・空白を含まないので、パスの差し替えはできない。形の確認を自前で書かない。
2. **エンコードではなく形で弾く。** `encodeURIComponent("..")` は `..` のままで、`%2E%2E` と書いても URL の決まりで `..` と同じに畳まれるので、エンコードだけでは守れない。`isId` を通った値はエンコードの要る文字を含まないので、`param` にはそのまま渡してよい（既存の画面はそうしている）。ID 以外の値を `param` に渡すルートを作るときは、同じように形を決めて確かめる。
3. **書き込み（POST・PATCH・DELETE）の `param` には、URL の値ではなく、読み込んだ API の応答に入っている ID を使う**（`TaskDetailPage` の `load.task.id`、運営の操作の行の ID）。応答の ID は DB にある値なので、URL に何を書かれても別のパスにはならない。

`<Link to>` で URL を組み立てるときは `encodeURIComponent` する（`UserLink.tsx`、`TasksPage.tsx`、`AdminTaskNewPage.tsx` の作成後のリンクがその形）。

## 7. D1 と drizzle

要点だけ書く。SQL の書き方や例は **`references/d1-drizzle.md`** にある。DB に書き込む処理、batch、raw SQL、マイグレーションを扱うときは読むこと。

- 読み取りの組み合わせや、「書き込み → 結果の確認」は `db.batch([...])` にまとめる。batch は 1 つのトランザクションで順に流れるので、途中にほかの書き込みが入らない。
- 状態を変える書き込みは「いまの状態がこれなら変える」という条件付きの 1 文にし（`UPDATE … WHERE status IN (…)`、`INSERT … SELECT … WHERE NOT EXISTS`）、1 行も変わらなければ成功にしない。理由を同じ batch の読み取りで調べて 404 / 403 / 409 を返す（`participation.ts` の `diagnose`、承認の `progressFailure`）。
- 「先に SELECT して確かめてから書く」形にしない。あいだに別のリクエストが入る。
  - 例外: 今の値と合わせた検証が必要なとき（部分更新で、送った値と DB の値を合わせて項目どうしの決まりを見る）は、読んだ `updatedAt` を UPDATE の条件に入れ、0 行なら同じ batch の読み取りで 404 / 409 を見分ける（`tasks/task-edit.ts`）。
- 一意制約・外部キー違反は、`isUniqueError`（`tasks/admin-approval-routes.ts`）と `isForeignKeyError`（`tasks/admin-routes.ts`）で見分けて 409 にする。新しく書かない。
- raw SQL は `db.prepare(sql).bind(...)` で値を渡す。文字列に値を埋め込まない。drizzle の `` sql`...${value}` `` も値はバインドされる。`sql.raw` は定数（`schema.ts` の `sqlStringList`）にだけ使う。
- batch に入れた select は列名で値を取り出すので、同じ名前の列（`id`、`status`、`created_at`）を並べると取り違える。``sql`${progress.id}`.as("progress_id")`` のように別名を付ける。
- 作成・更新の応答は `.returning()` で DB に入った行を返す（`tasks/task-edit.ts` の `writeTaskEdit` がその形）。入力から組み立てた値を返すと、DB の既定値や DB 側で決まる値とずれる。同じファイルのタスクの作成は、まだ組み立てた値（`task`）を 201 で返しているので、手本にしない。触るときは `.returning()` に直すことを提案する。
- テーブルを変えたら `pnpm db:generate` で SQL と `meta/` を作り、両方コミットする。適用済みのマイグレーションは書き換えない。

## 8. 外部への fetch と、応答のあとの処理

Discord への通知（`apps/api/src/discord/notify.ts`）が見本。外部に送る処理を足すときは、同じ形にする。

- 応答を返したあとに送るものは `runAfterResponse(c, promise)` に渡す。中で `c.executionCtx.waitUntil` を呼び、テストのように executionCtx がない場面でも落ちない。`waitUntil` を直接呼ばない。
- 送るのは、DB の書き込みが実際に成功し、状態が変わったときだけ。409 で何も変わらなかった操作では送らない。
- 利用者の操作の繰り返しで何度も送れる通知は、間引く。判定の依頼の運営向け通知は、`apps/api/src/tasks/review-notify.ts` の `claimReviewNotification` が「同じ人・同じタスクのどの行にも 10 分以内の `submit_notified_at` が無い」ことを条件に、条件付きの 1 文で送る権利を取り、取れたときだけ送る（同時に来ても 1 回だけ。送信に失敗しても戻さない）。`updated_at` のように意味のある日時は、権利の記録で変えない。運営が非承認にした・承認を取り消したときは、その batch の中で `resetReviewNotification` を流して記録を消す（運営に戻されたあとの出し直しは 10 分以内でも送る）。
- `signal: AbortSignal.timeout(ms)` で必ず打ち切る。`redirect: "manual"` にして 3xx を失敗として扱う（`"error"` は互換性フラグがないと使えない）。
- fetch はモジュールの読み込み時に取り出して持たない。呼ぶときに `fetch(...)` を引く（workerd で Illegal invocation になり、テストの `vi.spyOn` も効かなくなる）。差し替えたいときは `postToDiscord` のように引数で受け取る。
- Webhook の URL やトークンは秘密。ログにも例外のメッセージにも出さない。失敗のログには種類（`error.name`）や HTTP のステータスだけを残す。
- 送り先の URL は形を厳しく確かめる（`isDiscordWebhookUrl`）。設定の間違いで別の宛先に内容を送らないため。
- 利用者の文字列を外部の本文に埋め込むときは無害化する（`sanitizeForDiscord`、`allowed_mentions: { parse: [] }`）。表示名は `discord/notify.ts` の `displayName(name, githubUsername)` で決める（空や空白だけの名前はユーザー名にする。画面の `apps/web/src/format.ts` の `displayName(user)` とは別の関数で、こちらは `trim()` だけで確かめる）。

## 9. 安全面

ここには API を書くときの基本だけを置く。権限・セッション・外部 fetch・表示などの観点の一覧と実際にあった落とし穴は **security-checks** スキルにある。新しいルートや書き込みを足したら、そちらでも確かめる。

- Cookie は `httpOnly: true`、`secure: isSecure(c)`、`sameSite: "Lax"`、`path` を必ず付ける（`session.ts` の `sessionCookieOptions`。セッションの Cookie は `setSessionCookie` / `clearSessionCookie` だけで発行・削除する）。消すときは付けたときと同じ `path` と `secure` で `deleteCookie` する。
- セッションの Cookie には生の値、DB にはそのハッシュ（`sha256Hex`）を入れる。比べるときは `safeEqual` を使う（`auth/crypto.ts`）。
- ほかの人について返すときは、決めた項目だけを返す。`publicUserColumns`（承認のルート、`points/queries.ts`）と `publicUserSchema` を使い、`users` の行をそのまま返さない。`isAdmin` や作成者・承認者など「誰が運営か」が分かる情報を、メンバー向けの応答に混ぜていないか確かめる。
- ログインなしで DB に書き込めるルートを作らない。確認用のルートを足したら、公開する前に消す計画を立てる（雛形の `/api/health` は誰でも DB に書き込めたので消した）。
- 繰り返し押せる操作で、行が際限なく増えないか確かめる（参加 ⇔ 辞退のたびに進捗の行が増える、など）。必要なら上限や間隔を相談する。
- 本文の上限は 4 節のとおりルートごとに `jsonBodyLimit` を付ける。
- `/api` の応答のセキュリティヘッダーは、`index.ts` の `apiSecureHeaders`（hono 同梱の `secureHeaders`）が付ける。`app` のチェーンで `.use("/api/*", apiSecureHeaders)` を `.route("/api", api)` より前に置いているので、エラーや 404 の応答にも付く。この順番を変えない。画面と静的ファイルのヘッダーは `apps/web/public/_headers` で、`/api` には効かない。どちらも中身（CSP、HSTS を付けていない理由）の点検は security-checks の「セキュリティヘッダー」にある。

## 10. Workers ならではの注意

- モジュールの一番上に、リクエストをまたいで変わる値（キャッシュ、カウンター、ユーザーごとの状態）を置かない。同じ isolate が複数のリクエストを受けることも、すぐ捨てられることもある。
- 設定と秘密は `c.env` から読む。`process.env` は使わない。`.dev.vars` は手元用で、本番は `wrangler secret put`。
- 応答のあとも続ける処理は `runAfterResponse` 経由の `waitUntil` だけ。`await` せずに放った promise は途中で止まることがある。
- `crypto.randomUUID()` と `crypto.subtle` は Workers に最初からある。乱数やハッシュは `auth/crypto.ts` の `randomToken`・`sha256Hex` を使う。
- `apps/web/wrangler.jsonc` の `compatibility_date` や `compatibility_flags` を変えたら、`apps/api/vitest.config.ts` も合わせる。

## 11. テスト

書き方と例は **`references/testing.md`** にある。API のテストを書くとき、直すとき、レビューで足りないテストを探すときは読むこと。

- 置き場所は `apps/api/test/◯◯.test.ts`。Workers と同じ環境とテスト用の D1 で動く（`@cloudflare/vitest-plugin`）。
- `apps/api/test/helpers.ts` の `loginAsMember`・`loginAsAdmin`・`send`・`sendJson`・`request`・`insertProgress`・`insertGrant`・`insertReversal`・`insertMany` を使う。日時は `points-helpers.ts` の `freezeTime`。
- 新しいルートには、少なくとも「未ログイン 401」「権限がない 403」「成功」「入力の誤り 400」「状態が合わない 409」「ない ID で 404」を書く。
- 実行は `pnpm --filter @app/api test`。PR の前に `pnpm fmt`、`pnpm lint`、`pnpm typecheck`、`pnpm test` を通す（CI と同じ）。

## このリポジトリで実際にあった落とし穴

次のことが過去に見つかっている。直ったものも、同じ形が別のルートに出やすいので残している。書くときとレビューのときに確かめる。

- 本文なし・`text/plain` の POST が `{}` として検証され、全項目が必須のエラーで返った。JSON の本文を受け取るルートが、`jsonInput` と同じく Content-Type を確かめて 415 を返しているか確かめる（4 節）。
- 作成 API の 201 が、DB の行ではなく入力から組み立てた値を返していた（タスクの作成はまだこの形）。作成・更新の応答が `.returning()` の行か確かめる（7 節）。
- 本文の大きさに上限がなかった。本文を読むルートに `jsonBodyLimit` が validator より前に付いているか確かめる（4 節）。
- 検証エラーの形が API ごとにばらばら（`invalid_input` + `issues`、`invalid_period`、`invalid_cursor`、`invalid_json`）で、根っこのエラー文が zod の英語のままだった。新しく足すときは既存の形に合わせ、画面が出す文は日本語にする。
- hc の `param` に、URL から取った値をそのまま渡していて、`..%2F` で別の API を呼べた。6 節の「hc の `param` に渡す値」の 3 つ（`isId` での形の確認・エンコードに頼らない・書き込みには応答の ID）を守っているか確かめる。
- メンバー向けのタスク API が作成者を返し、誰が運営か推測できた。返す項目が仕様（issue #28 の 6 節）に合っているか、応答スキーマの `extend` の元までたどって確かめる（5 節）。
- ログインなしで DB に書き込める確認用のルート（`/api/health`）が残っていた。同じようなルートを足していないか確かめる。
- 運営の GitHub ID の環境変数を `Number()` で読み、`"1e3"` が 1000 になった。環境変数の読み方は validation-checks の「環境変数と外部から来る値」を見る。
- セキュリティヘッダーがなかった。`/api` の `apiSecureHeaders` と画面の `_headers` が残っているか確かめる（9 節）。

## 新しいルートを足すときの手順

1. 似たルートを探す（`grep -rn "\.post(\|\.get(" apps/api/src`）。同じ形があればそれに合わせる。
2. 入力と応答のスキーマを `packages/shared/src/index.ts` に足す（検証の観点は validation-checks）。
3. ルートをメソッドチェーンで書き、必要な middleware を付ける。運営用なら `adminRoutes` の下。
4. 書き込みは条件付きにし、0 行なら理由を調べて 404 / 403 / 409 を返す。
5. 失敗は `{ ok: false, error }`、成功は応答スキーマで `parse` してから返す。
6. `apps/api/test` にテストを足し、`pnpm --filter @app/api test` と `pnpm typecheck` を通す。
7. 画面から呼ぶなら `client.api.…` で呼び、`param` は 6 節の決まりで渡し、応答をスキーマで `parse` する。
8. docs/development.md の API の表（「タスクの参加の流れ」「運営の承認 API」など）に行を足す。
