---
name: security-checks
description: このリポジトリ（Hono + Cloudflare Workers + D1/drizzle + GitHub OAuth + Discord Webhook + React SPA）に変更を入れるとき・レビューするときのセキュリティの観点集。新しい API ルート、権限（運営とメンバー）、ログインやセッション、Cookie、参加・承認などの書き込み、Discord 通知や外部への fetch、画面での URL やユーザー入力の表示、秘密情報、ヘッダー、依存を触る変更では、頼まれていなくてもこのスキルで確かめる。「セキュリティ的に大丈夫？」「認可の漏れがないか見て」「この API 安全？」「脆弱性ないか確認して」「権限まわりをレビューして」「CSRF や XSS は大丈夫？」のような依頼で使う。リポジトリ全体の監査やペンテストを頼まれたときは、汎用の security-audit スキルを使い、このスキルはその補足として読む。
---

# security-checks

このリポジトリで変更を入れる・レビューするときに、どこを見ればよいかをまとめたもの。汎用の監査手順（偵察、攻撃クラスの網羅、報告書の作成）はグローバルの `security-audit` スキルにあるので、ここでは繰り返さない。ここにあるのは、このスタックとこのコードの既存の仕組みに沿った観点と、実際にあった落とし穴である。

## security-audit との使い分け

- 「全体を監査して」「ペンテストして」「網羅的にセキュリティレビューして」「報告書にまとめて」→ `security-audit` を使う。その途中でこのスキルの観点と「実際にあった落とし穴」を当てはめる。
- 1 つの PR・1 つの機能・差分のレビュー、実装中の自己チェック → このスキルだけでよい。触った境界に関係する節だけを読む。全部の節を毎回なぞる必要はない。
- 入力の形・長さ・文字種（zod スキーマ、制御文字、日時の形式など）は `validation-checks` スキルの担当。ここでは「検証が信頼の境界の内側で行われているか」だけを見る。
- API や画面の書き方そのもの（ルートの置き場所、応答の形、`useLoad` の使い方など）は `hono-patterns` と `react-patterns` スキルにある。ここでは、その書き方を外れたときに何が漏れるかを見る。

## 進め方

1. 差分（`git diff origin/main...`）から、触った境界を挙げる。新しいルート、Cookie、外部 fetch、DB の書き込み、画面への表示、設定ファイル。
2. 下の「このリポジトリの境界の地図」で、その境界を守っている既存の仕組みを確かめる。新しく仕組みを作る前に、既存のものを使えないかを先に見る。同じ目的の仕組みが 2 つあると、片方だけ直される。
3. 該当する観点の節を読み、細かい確認項目が要るときは [references/checklist.md](references/checklist.md) を開く。grep の例と、API のテストで確かめる書き方もそこにある。
4. 疑わしい点は、コードを読むだけで終わらせず、できるだけ API のテスト（`apps/api/test/helpers.ts` の道具）か、手元の開発サーバーへのリクエストで確かめる。
5. 「報告の形」に沿って、確度を付けて報告する。

## このリポジトリの境界の地図

| 境界           | 守っている仕組み                                                                                                         | 場所                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------ |
| ログインの有無 | `requireUser`（未ログインは 401）                                                                                        | `apps/api/src/auth/session.ts`                                                       |
| 運営かどうか   | `requireAdmin`（401 / 403）。`/admin/*` に一括でかかる                                                                   | `apps/api/src/auth/session.ts`、`apps/api/src/index.ts`                              |
| ログイン中の人 | `loadUser` が毎回 DB から読み、`c.var.user` に入れる                                                                     | `apps/api/src/auth/session.ts`                                                       |
| CSRF           | `sameOriginOnly`（書き込み系で Origin が違えば 403）と Cookie の `SameSite=Lax`                                          | `apps/api/src/auth/session.ts`                                                       |
| OAuth          | `state` と PKCE（`pkceChallenge`）、`safeEqual` での比較、一度きりの `oauth_tx` Cookie                                   | `apps/api/src/auth/routes.ts`、`apps/api/src/auth/crypto.ts`                         |
| セッション     | `startSession` / `endSession`。Cookie には生の値、DB には `sha256Hex` したもの                                           | `apps/api/src/auth/session.ts`                                                       |
| 同時操作       | 条件付きの `INSERT … SELECT … WHERE` / `UPDATE … WHERE status IN (…)` と D1 の `batch()`、`dedupe_key` などの一意制約    | `apps/api/src/tasks/participation.ts`、`apps/api/src/tasks/admin-approval-routes.ts` |
| 入力           | `packages/shared/src/index.ts` の zod スキーマ（`z.strictObject`）を API と画面で共有                                    | `apps/api/src/tasks/admin-routes.ts` の validator                                    |
| 出力           | 応答を shared の応答スキーマで `parse` してから返す。他人の情報は `publicUserSchema` の形                                | `packages/shared/src/index.ts`                                                       |
| Discord        | `isDiscordWebhookUrl`、`sanitizeForDiscord`、`allowed_mentions: { parse: [] }`、`redirect: "manual"`、`runAfterResponse` | `apps/api/src/discord/notify.ts`                                                     |
| 未処理の例外   | `app.onError` が中身を出さずに `internal_server_error` を返す                                                            | `apps/api/src/index.ts`                                                              |
| 秘密情報       | `.dev.vars`（Git 対象外）と `wrangler secret put`。型は `Bindings`                                                       | `apps/api/src/env.ts`、`apps/web/.dev.vars.example`                                  |

## 観点

### 認証と認可

- **新しいルートが、認証のかかる場所にあるかを確かめる。** `apps/api/src/index.ts` の `api` に直接 `.get` / `.post` を足すと、ログインは要求されない（`loadUser` は `c.var.user` を入れるだけで、断らない）。メンバー向けのルーターは先頭で `.use(requireUser)` を付ける（`taskRoutes`、`meRoutes`、`userRoutes` がその形）。運営用は `adminRoutes` の下に `.route` で足せば、`.use("/admin/*", requireAdmin)` が必ずかかる。この `.use` はルートより上に置く必要があるので、順番を入れ替えない。
- **ルートの中で「誰の資源か」を確かめる（IDOR）。** 認可の単位はログインの有無ではなく資源である。本人の進捗を変える処理は、`participation.ts` のように SQL の条件に `user_id = <ログイン中の人>` を入れる。ID をリクエストの本文やパスから受け取って「本人」として扱わない。操作した運営（`created_by` など）も `c.var.user` から入れ、本文から受け取らない。
- **運営が自分の分を承認・取り消しできないこと**のような、運営どうしの制約も SQL の条件（`ne(progress.userId, adminId)`）で守る。画面でボタンを隠すだけにしない。
- **権限の判定は毎回 DB の値で行う。** `requireAdmin` は `loadUser` が読んだ `users.is_admin` を見る。Cookie や JWT に権限を焼き込む形に変えると、運営から外しても権限が残る。
- **ユーザーを止める仕組みを足すときは、ログイン（`saveUserAndStartSession`）とセッションの読み込み（`loadUser`）の両方で弾き、そのユーザーの既存のセッションを消す。** 片方だけだと、ログイン済みの人が使い続けられる。運営が自分自身を止められないようにもする。
- **画面のガード（`App.tsx` の `RequireUser` / `RequireAdmin`）は表示の都合で、守りではない。** API 側に同じ判定があるかを必ず見る。

### 情報を返しすぎない

- 他人について返す項目は、仕様（#28 の 6 節）で決まったもの（ID・表示名・GitHub のユーザー名・アイコン・ポイント・順位・有効な獲得履歴）だけにする。運営かどうか、承認者、取り消しの記録、取り組み中のタスクは返さない。
- 応答は shared の応答スキーマで `parse` してから返す（`memberTaskSchema.parse` など）。`z.object` は知らないキーを落とすので、SELECT に余計な列が混ざっても出ていかない。ただしスキーマ自体に項目があれば出ていく。**メンバー向けのスキーマを運営用のスキーマから `extend` すると、`createdBy` のような運営の ID がそのまま出る**ので、extend の元に何が入っているかを確かめる。
- 他人の情報には `publicUserSchema` の形を使う。`toPublicUser`（`auth/routes.ts`）は本人用で `isAdmin` を含むので、他人を返す処理に流用しない。
- 404 と 403 の出し分けで、存在や権限を推測されないかも見る。メンバーが他人の資源に触れるときは、404 に寄せるのが基本。

### CSRF

- 書き込みは POST / PATCH / DELETE にし、**GET で状態を変えない。** `sameOriginOnly` は GET / HEAD / OPTIONS を素通しする。
- `sameOriginOnly` は Origin ヘッダーがないリクエストも通す（curl やテストのため）。これは `SameSite=Lax` の Cookie と組で成り立っている。セッション Cookie の `sameSite` を `None` にしたり、Origin のチェックを外したりしない。
- CORS のミドルウェアを足して他のオリジンに資格情報付きのアクセスを許すと、この前提が崩れる。足す前に相談する。

### OAuth とログイン

- `state` と PKCE の verifier は `oauth_tx` Cookie（`path=/api/auth`、10 分）に入れ、コールバックで成否にかかわらず消す。比較は `safeEqual`。この流れを変えるときは、state の検証を飛ばす分岐ができていないかを見る。
- **ログイン後に戻る先（`next` など）を足すときは、`/` で始まり `//` や `/\` で始まらない相対パスだけを許す。** 外部の URL や `javascript:` を受けるとオープンリダイレクトになる。戻り先は state と一緒に `oauth_tx` に入れ、クエリから直接読まない。
- `redirect_uri` はリクエストの origin から作っている（`callbackUrl`）。Host を偽れる経路を足さない。
- GitHub のアクセストークンは保存していない。必要になっても DB やログに残さない。scope は `read:user` から広げない。

### セッション

- Cookie は `httpOnly`、`secure`（https のとき。`isSecure`）、`sameSite: "Lax"`、`path: "/"`。属性を変えるときは理由を書く。`__Host-` 接頭辞を付けるなら、http の localhost では Secure を付けられない点を考える。
- 期限は `SESSION_SECONDS`（30 日）で固定。延長や全端末ログアウトを足すときは、`sessions` の行を消せば即座に失効することを使う。
- ログイン時は `startSession` が古いセッションを消して新しい値を発行する（セッション固定化の対策）。この順を崩さない。

### 同時操作と冪等性

- 状態を変える書き込みは「いまの状態がこれなら変える」という条件付きの 1 文にし、変わった行が 0 なら成功にせず 409 を返す。読んでから書く（SELECT → if → UPDATE）形にしない。間に別のリクエストが入る。
- 台帳（`point_entries`）に足してから進捗を変える処理は、`approveStatements` / `reverseStatements` のように 1 回の `batch()` で、「条件付きで台帳に足す → 足せたときだけ進捗を変える」の順に流す。逆にすると台帳に 1 行も入らない。
- 二重付与は一意制約（`dedupe_key`、`reverses_entry_id`）で最後に止める。同時に押されたときの UNIQUE 違反は `isUniqueError` で 409 に変える。
- 取り消しなどは「いま有効なもの」を探すのではなく、対象の行 ID を指定させる。古い要求が新しい行を消さないようにするため。
- 通知は、書き込みで実際に状態が変わったときだけ送る（409 のときは送らない）。

### 入力の検証

詳細は `validation-checks` スキルに任せる。ここで見るのは次の 3 点。

- 検証は API 側で行う。画面の検証は案内のためで、守りではない。
- 本文は `z.strictObject` で受け、知らないキー（`createdBy`、`isAdmin`、`type` など）を断る。DB に入れる値を `{ ...input }` で広げるときは、スキーマが strict であることを確かめる。
- SQL は drizzle のクエリか `prepare(...).bind(...)` で組み、文字列の連結で値を埋めない。`participation.ts` の `IN (…)` のようにプレースホルダの番号だけを組み立てるのはよい。

### XSS と表示

- React のテキストとして出す限りエスケープされる。`dangerouslySetInnerHTML` は使わない。Markdown の表示などで要るなら、相談してから無害化の方法を決める。
- **ユーザーが入れた URL を `href` や `src` に入れるときは、`https:`（と必要なら `http:`）だけを許す。** `javascript:` や `data:` を通さない。GitHub から受け取るアバターの URL も外部の値として扱う。
- クエリの値（`login_error` など）やエラーの文字列をそのまま画面に出さない。決めたキーの一覧から文言を選び、知らない値は固定の文言にする。値を埋め込むと、偽の案内文を出すのに使われる。
- 例外のメッセージ（`e.message`）を利用者向けの表示に使わない。開発用の文言や内部の情報が出る。

### エラーとログ

- 未処理の例外は `app.onError` が `internal_server_error` にする。ルートの中で例外の中身や SQL を応答に入れない。
- ログには秘密（Cookie、トークン、Webhook の URL、Client Secret）を出さない。外部通信の失敗は `notify.ts` のように、状態コードか `error.name` だけを残す。URL を含むエラーメッセージを丸ごと出さない。

### セキュリティヘッダー

- ヘッダーが付いているかを確かめる。付けるなら、静的ファイル（画面）は `apps/web/public/_headers`、`/api` は hono 同梱の `secureHeaders()`（`hono/secure-headers`）の 2 か所にそろえて付ける。`wrangler.jsonc` の `run_worker_first` で `/api/*` は Worker が返すので、`_headers` は API の応答には効かない。
- CSP を書くときは、実際に読み込んでいる外部の先だけを許す。`apps/web/index.html` の Google Fonts（`fonts.googleapis.com`、`fonts.gstatic.com`）と、アバターの `avatars.githubusercontent.com`。`frame-ancestors 'none'`、`X-Content-Type-Options: nosniff`、`Referrer-Policy` も合わせて見る。
- 開発サーバー（Vite）は HMR のためにインラインのスクリプトを使うので、CSP は本番のビルドで確かめる。

### 量の制限

- レート制限の仕組みがあるかを確かめる。なければ、新しい書き込みの API を足すときに、繰り返し呼ばれて行が無制限に増えないか（参加 ⇔ 辞退の往復で `released` の行が増える、など）を見る。仕組みを足すなら、新しいパッケージや Cloudflare の機能を入れる前に相談する。
- 本文の大きさは `hono/body-limit`（hono 同梱）で制限できる。一覧 API の件数の上限も合わせて見る。

### 外部への fetch と Webhook

- 外部に送る先は固定のホストにする。利用者の入力や設定から宛先を作るなら、`isDiscordWebhookUrl` のように scheme・ホスト・ポート・パスを厳しく確かめる（SSRF と、設定の間違いで内容を別の先に送る事故の両方を防ぐ）。
- リダイレクトをたどらない。`redirect: "manual"` にして 3xx を失敗として扱う（`postToDiscord` の形）。互換性フラグを変えて `"error"` にする必要はない。
- タイムアウトを付ける（`AbortSignal.timeout`）。応答のあとに送るものは `runAfterResponse`（`waitUntil`）で包み、失敗を外に出さない。
- Discord に送る文字列は `sanitizeForDiscord` を通し、本文には `allowed_mentions: { parse: [] }` を付ける。名前やタスク名にメンション・Markdown・リンク・双方向の制御文字が入っても崩れないようにする。新しい通知を足すときも、`postToDiscord` を経由する。
- **Webhook の URL は秘密として扱う。** 知っていれば誰でも投稿できる。ログ、例外、応答、テストのスナップショット、Issue・PR に出さない。

### 秘密情報

- 値は `apps/web/.dev.vars`（`.gitignore` 済み）と、本番では `pnpm exec wrangler secret put <名前>`（`apps/web` で）にだけ置く。`wrangler.jsonc` の `vars` に書かない。新しい秘密を足したら、`Bindings`（`apps/api/src/env.ts`）と `.dev.vars.example`（値は空）に名前だけ足す。
- `pnpm build` の `apps/web/dist/` には `.dev.vars` がコピーされるので、配ったりアップロードしたりしない。
- このリポジトリは公開されている。差分に秘密らしい値（`ghp_`、`discord.com/api/webhooks/` の続き、長いランダム文字列）がないかを見る。

### 開発用の仕組みを残さない

- 雛形の `POST /api/health`（未ログインで DB に書ける確認用のルート）と、それを呼ぶ画面の部品が残っていないかを確かめる。公開前に消す前提のものである。同じような確認用のルートや、権限を飛ばすデバッグ用の分岐を新しく足さない。どうしても足すなら、公開前に消す一覧（README の「本番に出すとき」）に載せる。
- 開発用の案内（`.dev.vars` の場所など）がメンバーの画面に出ないかも見る。

### 画面から API を呼ぶとき

- `hono/client` の `hc` は、`param` に渡した値をエンコードしない（`replaceUrlParam` がそのまま埋め込む）。URL のパラメータ（`useParams` の値）を渡すときは `encodeURIComponent` してから渡すか、形（UUID など）を確かめてから渡す。そのままだと `..%2F` などで別の API のパスに差し替えられ、POST / DELETE が別の資源に飛ぶ。
- API の失敗は `responseError` で例外にし、401 を `UnauthorizedError` として扱う。応答の本文をそのまま表示しない。

### 依存

- `pnpm audit --prod` で本番の依存を確かめる。開発用だけの依存（drizzle-kit 経由のものなど）の指摘は、本番に入らないことを確かめたうえで情報として扱う。
- バージョンを上げる・ライブラリを足す提案は、変更せずに理由と選択肢を示して相談する。

## このリポジトリで実際にあった落とし穴

一般化して書いている。似た形を見つけたら、直っているかどうかをその場で確かめる。

- 誰でも呼べる確認用の書き込みエンドポイントが、本番に出す前提の雛形に残っていた。`api` に直接足したルートには認証がかからないことを確かめる。
- メンバー向けの応答スキーマが運営用のタスクのスキーマを extend していて、作成者（運営）の ID と名前が返っていた。他人について返す項目が仕様の一覧に収まっているかを、スキーマの extend の元までたどって確かめる。
- URL のパラメータを `hc` の `param` にそのまま渡していた。パスの差し替えができないかを確かめる。
- ログイン画面が、知らない `login_error` の値を文言に埋め込んで表示していた。クエリの値を表示に使っていないかを確かめる。
- GitHub アカウントがあれば誰でもメンバーになれ、外す手段がなかった。ユーザーを止める仕組みがログインと `loadUser` の両方で効いているかを確かめる。
- セキュリティヘッダーがどこにも付いていなかった。`_headers` と `secureHeaders()` の両方を確かめる。
- レート制限がなく、参加と辞退の往復で行が増え続けた。書き込みの API で行が無制限に増えないかを確かめる。
- 問題がなかったところ（守りの手本として使える）: admin のルートすべての 403、Origin チェック + SameSite=Lax、state + PKCE、セッション固定化の対策、条件付き書き込み + batch、strictObject による mass assignment の防止、Discord の無害化。

## 報告の形

見つけたものごとに、次をまとめる。

```
### <短い題名>（重要度: 高 / 中 / 低 / 情報、確度: 確認済み / 高い / 要確認）
- 場所: <ファイル:行>（関数名）
- 何が起きるか: 誰が（未ログイン / メンバー / 運営）、何をすると、誰の何に影響するか
- 根拠: 該当するコードの抜粋、または再現の手順と結果（テスト・curl の出力）
- 直し方: 既存の仕組み（requireUser など）を使う最小の修正
- 仕様の判断が要るか: 要る場合は選択肢
```

- **確度**の付け方: 実際にリクエストやテストで再現した → 確認済み。コードの経路を最後まで追えたが動かしていない → 高い。前提（設定、他のコードの挙動）に依存していて確かめていない → 要確認。要確認のものは、何を確かめれば確定するかを書く。
- **重要度**は、影響を受ける人と資源、攻撃に必要な条件（未ログインでできるか、運営の操作が要るか）で決める。理論上の弱さだけで、具体的な影響がないものは「情報」にする。
- 問題がなかった観点も、何を見て問題なしとしたかを 1 行ずつ書く。レビューの範囲が伝わる。
- 修正を頼まれていないときは、直さずに報告だけにする。直すときは、修正と同じ PR に、その穴を突くテスト（`apps/api/test/`）を足す。
