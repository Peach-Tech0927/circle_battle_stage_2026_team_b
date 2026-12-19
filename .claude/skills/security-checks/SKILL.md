---
name: security-checks
description: "このリポジトリの変更や差分を、セキュリティの面から点検するスキル（認証と認可、返す情報、CSRF、OAuth とセッション、同時操作、XSS、外部への fetch、秘密情報、ヘッダー）。「セキュリティ的に大丈夫？」「認可の漏れがないか見て」「この API 安全？」「脆弱性ないか確認して」「権限まわりをレビューして」「CSRF や XSS は大丈夫？」と頼まれたときに使う。頼まれていなくても、権限・ログインやセッション・Cookie・外部への fetch・秘密情報に関わる変更を入れた・レビューするときは、このスキルで確かめること。実装の書き方は hono-patterns・react-patterns、入力の形や長さの決まりは validation-checks を使う。リポジトリ全体の監査やペンテストは汎用の security-audit を使い、このスキルはその補足として読む。"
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
| セッション     | `startSession` / `endSession` / `endAllSessions` と `loadUser` の延長。Cookie には生の値、DB には `sha256Hex` したもの   | `apps/api/src/auth/session.ts`                                                       |
| 同時操作       | 条件付きの `INSERT … SELECT … WHERE` / `UPDATE … WHERE status IN (…)` と D1 の `batch()`、`dedupe_key` などの一意制約    | `apps/api/src/tasks/participation.ts`、`apps/api/src/tasks/admin-approval-routes.ts` |
| 入力           | `packages/shared/src/index.ts` の zod スキーマ（`z.strictObject`）を API と画面で共有                                    | `apps/api/src/tasks/admin-routes.ts` の validator                                    |
| 出力           | 応答を shared の応答スキーマで `parse` してから返す。他人の情報は `publicUserSchema` の形                                | `packages/shared/src/index.ts`                                                       |
| Discord        | `isDiscordWebhookUrl`、`sanitizeForDiscord`、`allowed_mentions: { parse: [] }`、`redirect: "manual"`、`runAfterResponse` | `apps/api/src/discord/notify.ts`                                                     |
| 本文の大きさ   | `jsonBodyLimit`（64KB を超えたら 413）。本文を読むルートごとに付ける                                                     | `apps/api/src/body-limit.ts`、`apps/api/src/tasks/admin-routes.ts`                   |
| URL の ID      | `isId`（英数字・`_`・`-` の 1〜64 文字）。合わなければ API を呼ばない                                                    | `apps/web/src/ids.ts`                                                                |
| ヘッダー       | 画面と静的ファイルは `_headers`（CSP など）、`/api` は `apiSecureHeaders`（`secureHeaders`）                             | `apps/web/public/_headers`、`apps/api/src/index.ts`                                  |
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
- 応答は shared の応答スキーマで `parse` してから返す（`memberTaskSchema.parse` など）。`z.object` は知らないキーを落とすので、SELECT に余計な列が混ざっても出ていかない。ただしスキーマ自体に項目があれば出ていく。**メンバー向けのスキーマを運営用のスキーマから `extend` すると、`createdBy` のような運営の ID がそのまま出る。** そのため `packages/shared` では、メンバーにも運営にも返してよい項目だけの土台 `taskBaseSchema`（export していない）を置き、運営用の `taskSchema`（`createdBy` あり）とメンバー向けの `memberTaskSchema` をそれぞれそこから `extend` している。運営用から `omit` する形にしないのは、運営用に項目が増えたときにメンバー向けへ自動で混ざるため。新しいメンバー向けのスキーマも、extend の元に何が入っているかを確かめる。SELECT の列も同じで、メンバー向けの問い合わせ（`tasks/member-tasks.ts`）は列を `memberTaskColumns` に 1 つずつ書いている（`getTableColumns` から除く形にしない）。ここに運営だけの列（`created_by` など）を足さない。
- 他人の情報には `publicUserSchema` の形を使う。`toPublicUser`（`auth/routes.ts`）は本人用で `isAdmin` を含むので、他人を返す処理に流用しない。
- 404 と 403 の出し分けで、存在や権限を推測されないかも見る。メンバーが他人の資源に触れるときは、404 に寄せるのが基本。

### CSRF

- 書き込みは POST / PATCH / DELETE にし、**GET で状態を変えない。** `sameOriginOnly` は GET / HEAD / OPTIONS を素通しする。
- `sameOriginOnly` は Origin ヘッダーがないリクエストも通す（curl やテストのため）。これは `SameSite=Lax` の Cookie と組で成り立っている。セッション Cookie の `sameSite` を `None` にしたり、Origin のチェックを外したりしない。
- CORS のミドルウェアを足して他のオリジンに資格情報付きのアクセスを許すと、この前提が崩れる。足す前に相談する。

### OAuth とログイン

- `state` と PKCE の verifier は `oauth_tx` Cookie（`path=/api/auth`、10 分）に入れ、コールバックで成否にかかわらず消す。比較は `safeEqual`。この流れを変えるときは、state の検証を飛ばす分岐ができていないかを見る。
- **ログイン後に戻る先（`next`）は shared の `safeNextPath` だけで判定する。** `/` で始まる同じオリジンのパスだけを許し、`//`・`/\`・`/api/`・`/login` を断る。外部の URL や `javascript:` を受けるとオープンリダイレクトになる。戻り先は `/api/auth/login` で検証して別の Cookie（`oauth_next`）に入れ、コールバックでもう一度検証してから移る。`oauth_tx` は `.` で分けて読むので、同じ Cookie に足さない。
- `redirect_uri` はリクエストの origin から作っている（`callbackUrl`）。Host を偽れる経路を足さない。
- GitHub のアクセストークンは保存していない。必要になっても DB やログに残さない。scope は `read:user` から広げない。

### セッション

- Cookie は `httpOnly`、`secure`（https のとき。`isSecure`）、`sameSite: "Lax"`、`path: "/"`、`Domain` なし。名前は https なら `__Host-session`、http の localhost なら `session`（`sessionCookieName`。http では Secure を付けられず `__Host-` が使えないため）。読むのもその環境の名前だけ。属性を変えるときは理由を書く。
- **セッションの Cookie の発行・削除は `session.ts` の `setSessionCookie` / `clearSessionCookie` だけで行う。** 直接 `setCookie` / `deleteCookie` を呼ぶと、名前や属性がずれ、https で消えない Cookie が残る。この 2 つは `c.var.sessionCookieDecided` を立て、`loadUser` の延長の Cookie はそれが立っていないときだけ付く（ログアウトの削除やログインの発行を、延長の `Set-Cookie` で上書きしない）。テストは `getSetCookie().filter(...)` で、その名前の `Set-Cookie` が 1 つだけかを見る。
- 期限は、使わなければ `SESSION_IDLE_SECONDS`（14 日）、使ってもログインから `SESSION_ABSOLUTE_SECONDS`（60 日。`sessions.created_at` から）。失効の判定は `expires_at` と「`created_at` + 60 日」の両方で行う。延長は `loadUser` で、新しい期限が今の期限より 1 日以上長いときだけ、旧 `expires_at` を `WHERE` に入れた条件付き UPDATE で書く（1 日 1 回まで、同時のリクエストで 1 回だけ）。延ばせなかった（0 行）ときは Cookie を付け直さない。
- 全端末からのログアウト（`POST /api/auth/logout-all`、`endAllSessions`）と運営の無効化は、`sessions` の行を消して即座に失効させる。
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
- クエリの値（`login_error` など）やエラーの文字列をそのまま画面に出さない。決めたキーの一覧から文言を選び、知らない値は固定の文言にする。値を埋め込むと、他人に送った URL で偽の案内文（「このサイトは移転しました。◯◯ でログインしてください」など）を出すのに使われる。手本は `LoginPage.tsx` の `LOGIN_ERRORS` と `loginErrorMessage`（`Object.hasOwn` で確かめてから引く。`LOGIN_ERRORS[code]` だけだと `toString` などの継承したキーに当たる）。
- 例外のメッセージ（`e.message`）を利用者向けの表示に使わない。開発用の文言や内部の情報が出る。

### エラーとログ

- 未処理の例外は `app.onError` が `internal_server_error` にする。ルートの中で例外の中身や SQL を応答に入れない。
- ログには秘密（Cookie、トークン、Webhook の URL、Client Secret）を出さない。外部通信の失敗は `notify.ts` のように、状態コードか `error.name` だけを残す。URL を含むエラーメッセージを丸ごと出さない。

### セキュリティヘッダー

- 付ける場所は 2 か所。画面と静的ファイルは `apps/web/public/_headers`（CSP、`X-Content-Type-Options: nosniff`、`Referrer-Policy`、`X-Frame-Options: DENY`、`Permissions-Policy`）、`/api` は `apps/api/src/index.ts` の `apiSecureHeaders`（hono 同梱の `secureHeaders`。CSP は `default-src 'none'`）。`wrangler.jsonc` の `run_worker_first` で `/api/*` は Worker が返すので、`_headers` は API の応答には効かない。片方を変えたら、もう片方とそろっているか（`Referrer-Policy` など）を見る。
- **外から読み込む先を増やしたら、`_headers` の CSP にも足す。** いま許しているのは自分のオリジンと、Google Fonts（`fonts.googleapis.com`、`fonts.gstatic.com`）、アバターの `avatars.githubusercontent.com`、画像の `data:` だけ。`script-src` は `'self'` だけで、インラインのスクリプトと eval は許していない。
- zod は `packages/shared/src/index.ts` の `z.config({ jitless: true })` で eval を使わずに検証している。これを消すと、zod が `new Function` を試すたびにブラウザが CSP 違反を報告する。CSP に `'unsafe-eval'` を足して済ませない。
- HSTS は、本番のドメインが決まるまで付けない決まり（`index.ts` は `strictTransportSecurity: false`、`_headers` にも書いていない）。付けるときは、`includeSubDomains` が独自ドメインのサブドメインにも長く残ることを考えて相談する。
- `_headers` は `pnpm dev` では効かない（Vite の HMR もインラインのスクリプトを使う）。CSP やヘッダーは `pnpm build` のあとの `vite preview` で確かめる（手順は [references/checklist.md](references/checklist.md) の 10 節）。

### 量の制限

- レート制限は `apps/api/src/rate-limit.ts`（Workers の Rate Limiting バインディング。上限は `apps/web/wrangler.jsonc` の `ratelimits`）。書き込みはログイン中の人ごとに 60 秒 30 回（ログアウトと全端末ログアウトは対象外。盗まれたセッションで枠を埋められても、持ち主が締め出せるように）、`/api/auth/login`・`/api/auth/callback` は IP（`CF-Connecting-IP`）ごとに、別々に 60 秒 30 回。数え方は拠点ごとのおおよその値なので、厳密な上限が要るもの（ポイントの付与の回数など）は、これに頼らず書き込みの条件で守る。
- `writeRateLimit` の位置（`loadUser`・`requireAdmin` のあと、ルートより前）と、`authRateLimit` が IP の無い要求を素通しにせず固定のキーで数えていることが崩れていないかを見る。バインディングが無いとき・例外のときに素通しなのは、障害で全員が止まらないための決まり。
- レート制限は行が増える速さを抑えるだけ。新しい書き込みの API を足すときは、繰り返し呼ばれて行が無制限に増えないか（参加 ⇔ 辞退の往復で `released` の行が増える、など）を見る。利用者の操作で外部に送る通知は、`claimReviewNotification`（`apps/api/src/tasks/review-notify.ts`）のように間引く（運営が非承認にした・承認を取り消したあとの出し直しは、間引きを解いて送る）。
- 本文を読む新しいルートに `jsonBodyLimit`（`apps/api/src/body-limit.ts`）が付いているか。付け方は `hono-patterns` の 4 節。一覧 API の件数の上限も合わせて見る。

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

- 雛形にあった `/api/health`（未ログインで DB に書ける確認用のルート）と、それを呼ぶホームの「DB との接続（確認用）」は消した。使われなくなった `health_checks` テーブルも、マイグレーション 0006 で消した。同じような確認用のルートや、権限を飛ばすデバッグ用の分岐を新しく足さない。どうしても足すなら、公開前に消す一覧（docs/development.md の「本番に出すとき」）に載せる。
- 開発用の案内（`.dev.vars` の場所など）がメンバーの画面に出ないかも見る。

### 画面から API を呼ぶとき

- URL のパラメータ（`useParams` の値）を、`apps/web/src/ids.ts` の `isId` を通さずに `hc` の `param` に渡していないか。`..%2F` などで別の API のパスに差し替えられ、POST / DELETE が別の資源に飛ぶ。`encodeURIComponent` だけでは `..` が残るので、形の確認と、書き込みに API の応答の ID を使っているかまで見る。決まりは `hono-patterns` の「hc の `param` に渡す値」にある。
- API の失敗は `responseError` で例外にし、401 を `UnauthorizedError` として扱う。応答の本文をそのまま表示しない。

### 依存

- `pnpm audit --prod` で本番の依存を確かめる。開発用だけの依存（drizzle-kit 経由のものなど）の指摘は、本番に入らないことを確かめたうえで情報として扱う。
- バージョンを上げる・ライブラリを足す提案は、変更せずに理由と選択肢を示して相談する。

## このリポジトリで実際にあった落とし穴

一般化して書いている。直ったものも、同じ形が別の場所に出やすいので残している。似た形を見つけたら、直っているかどうかをその場で確かめる。

- 誰でも呼べる確認用の書き込みエンドポイント（`/api/health`）が、本番に出す前提の雛形に残っていた。`api` に直接足したルートには認証がかからないことを確かめる。
- メンバー向けの応答スキーマが運営用のタスクのスキーマを extend していて、作成者（運営）の ID と名前が返っていた（いまは `taskBaseSchema` から書いている）。他人について返す項目が仕様の一覧に収まっているかを、スキーマの extend の元と SELECT の列までたどって確かめる。
- URL のパラメータを `hc` の `param` にそのまま渡していた。`isId` を通しているか、パスの差し替えができないかを確かめる。
- ログイン画面が、知らない `login_error` の値を文言に埋め込んで表示していた。クエリの値を表示に使っていないか、固定の一覧から `Object.hasOwn` で引いているかを確かめる（「XSS と表示」）。
- 運営の GitHub ID の環境変数を `Number()` で読み、`"1e3"` や `"0x10"` を書き間違えると意図しない ID（1000、16）が運営になった。読み方は `validation-checks` の「環境変数と外部から来る値」。
- GitHub アカウントがあれば誰でもメンバーになれ、外す手段がなかった。ユーザーを止める仕組みがログインと `loadUser` の両方で効いているかを確かめる。
- セキュリティヘッダーがどこにも付いていなかった。`_headers` と `apiSecureHeaders` の両方が残っているか、読み込み先を増やした変更で CSP を足しているかを確かめる。
- 本文の大きさに上限がなかった。本文を読むルートに `jsonBodyLimit` が付いているかを確かめる（`hono-patterns` の 4 節）。
- レート制限がなく、参加と辞退の往復で行が増え続け、判定の依頼と取り下げの往復で運営向けの Discord 通知を大量に送れた（#44 でレート制限と通知の間引きを足した。行の掃除はしていない）。書き込みの API で行が無制限に増えないか、通知を繰り返し送らせられないかを確かめる。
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
