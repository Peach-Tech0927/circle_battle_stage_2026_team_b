# ももポ

「ももポ」は、PeachTech のメンバーがタスクに取り組んでポイントを貯めるアプリです。
いまは雛形の段階で、GitHub ログイン、メンバー画面と運営画面の切り替え、画面・API・DB のつながりを確認できます。

## 必要なもの

| もの    | バージョン              | 入れ方                                            |
| ------- | ----------------------- | ------------------------------------------------- |
| Git     | 最近のもの              | <https://git-scm.com/> からインストール           |
| Node.js | 22.22 以上（24 を推奨） | <https://nodejs.org/ja> から LTS 版をインストール |
| pnpm    | 10 以上                 | `npm install -g pnpm`                             |

Windows は Windows 11 が対象です（Cloudflare の開発ツールの対応環境に合わせています）。ターミナルは PowerShell を使ってください。
Windows での動作はまだ確かめられていません。うまくいかない点があれば教えてください。

pnpm のバージョンは細かく気にしなくて大丈夫です。このリポジトリで使うバージョン（`package.json` の `packageManager`）に自動で切り替わります。

### Node.js と pnpm が入っているか確かめる

ターミナル（Windows は PowerShell）で次を実行します。

```sh
node -v
pnpm -v
```

- `node -v` で `v22.22.0` 以上の番号が出れば、Node.js は大丈夫です。「コマンドが見つからない」と出るか番号が古い場合は、<https://nodejs.org/ja> から LTS 版をインストールして、ターミナルを開き直してください。
- `pnpm -v` で番号が出れば、pnpm は入っています。「コマンドが見つからない」と出たら、次の手順で入れてください。

### pnpm が入っていない場合

pnpm は、このプロジェクトで使うパッケージ（ライブラリ）を入れるための道具です。Node.js を入れたあとに、次を 1 回だけ実行します。

```sh
npm install -g pnpm
```

終わったらターミナルを開き直し、`pnpm -v` で番号が出ることを確かめてください。

うまくいかないとき:

- **mac で `EACCES`（権限がない）と出る**: Node.js を公式インストーラで入れ直すか、<https://pnpm.io/ja/installation> にある別の入れ方を試してください。`sudo` を付けて実行するのはおすすめしません。
- **Windows で「スクリプトの実行が無効」と出る**: PowerShell の設定で止められています。「困ったとき」を見てください。
- **入れたのに `pnpm` が見つからない**: ターミナルを開き直してください。開き直す前のターミナルは、新しく入れたコマンドを知りません。

Docker や Cloudflare のアカウントは、ローカルで動かすだけなら要りません。

## はじめかた

```sh
git clone https://github.com/Peach-Tech0927/circle_battle_stage_2026_team_b.git
cd circle_battle_stage_2026_team_b
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` は依存のインストールとローカル DB の用意を行い、`pnpm dev` は開発サーバーを起動します。

ブラウザで <http://localhost:5173/> を開き、ログインページが表示されれば成功です。
ログインするには、次の「GitHub ログインの設定」が必要です。

開発サーバーを止めるときは、ターミナルで Ctrl + C を押します。

うまく動かなくなったら、もう一度 `pnpm bootstrap` を実行してください。何度実行しても安全です。

## GitHub ログインの設定

`apps/web/.dev.vars` を開き、共有された開発用 OAuth App の値を `=` の右側に書きます。引用符やスペースは付けません。

```
GITHUB_CLIENT_ID=
GITHUB_CLIENT_SECRET=
ADMIN_GITHUB_IDS=
```

| 変数                   | 入れるもの                                                        |
| ---------------------- | ----------------------------------------------------------------- |
| `GITHUB_CLIENT_ID`     | OAuth App の Client ID                                            |
| `GITHUB_CLIENT_SECRET` | OAuth App の Client Secret                                        |
| `ADMIN_GITHUB_IDS`     | 運営にする人の GitHub の数値 ID。複数ならカンマ区切り。空でもよい |

書き換えたら `pnpm dev` を起動し直してください。

- 自分の数値 ID は、`https://api.github.com/users/（自分のユーザー名）` を開いて `"id"` を見ると分かります。
- `ADMIN_GITHUB_IDS` の値は、半角の数字だけのものを読みます。`1e3` や `0x10` のような値は無視されます。
- `ADMIN_GITHUB_IDS` に書いた人は、次にログインしたときに運営になります。一度運営になった人は、ここから消しても運営のままです。運営から外すときは、ここから ID を消したうえで、DB の `users.is_admin` を 0 にします（ここに残っていると、次のログインでまた運営になります）。
- OAuth App のコールバック URL は `http://localhost:5173/api/auth/callback` です。

## ログインを試す

「GitHub ログインの設定」を済ませて `pnpm dev` を起動したあと、次の順で試します。

1. ブラウザで <http://localhost:5173/> を開く（ログインページに移る）
2. 「GitHub でログイン」を押す
3. GitHub の画面に移るので、「Authorize」を押す（GitHub にログインしていなければ、先にログインを求められる）
4. ホームに戻り、右上に自分の名前（狭い画面ではアイコンだけ）と、「みんなの獲得」「今週のランキング」が表示されれば成功（どれも DB から読むので、画面・API・DB がつながっていることも分かる。ログインしていない状態で別のページを開いた場合は、そのページに戻る）
5. 右上の「ログアウト」を押すと、ログインページに戻る

`ADMIN_GITHUB_IDS` に自分の ID を書いた人は、右上に「運営画面へ」が出ます。タスクの作成は、運営画面の「タスク」から行います。

うまくいかないとき:

| 画面の表示                                        | 原因と直し方                                                                                                  |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| 「ログインの準備ができていません」                | `apps/web/.dev.vars` の `GITHUB_CLIENT_ID` か `GITHUB_CLIENT_SECRET` が空。値を入れて `pnpm dev` を起動し直す |
| GitHub の画面で redirect_uri のエラー             | OAuth App のコールバック URL が `http://localhost:5173/api/auth/callback` になっていない                      |
| 「GitHub からユーザー情報を取得できませんでした」 | Client ID か Client Secret の貼り間違い。前後に空白や引用符が入っていないかも確かめる                         |
| 「ログインの途中で時間が経ちすぎたか…」           | ログイン開始から 10 分以上経ったか、別のタブから戻った。もう一度「GitHub でログイン」を押す                   |
| 「ログインの処理に失敗しました」                  | ユーザーやセッションを DB に保存できなかった。`pnpm db:migrate:local` を済ませたか確かめる                    |
| 「このアカウントは無効になっています」            | 運営がそのメンバーを無効にしている（「メンバーの無効化」）。運営の画面の「メンバー」で有効に戻せる            |
| 「操作が多すぎます…」                             | ログインの開始か戻りを、同じ IP から 1 分に 30 回より多く開いた（「レート制限」）。1 分ほど待ってからやり直す |

ログインページの文は利用者向けなので、設定の直し方は出しません。どの理由で失敗したかは、URL の `login_error`（`not_configured`・`github_failed`・`server_error`・`disabled`・`rate_limited` など）で分かります。

## Discord 通知の設定

Discord のチャンネルに、Webhook で通知を送ります（#28 の 7 節。#61 でお知らせの作成とタスクの公開を足しました）。設定しなくても、ほかの機能はそのまま動きます（未設定の通知だけ送りません）。

| 変数                         | 入れるもの                              | 送るとき                                                                                                     |
| ---------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `DISCORD_MEMBER_WEBHOOK_URL` | メンバー向けチャンネルの Webhook の URL | 運営が承認してポイントが確定したとき、運営がお知らせを作ったとき、運営がタスクを募集中（`open`）で作ったとき |
| `DISCORD_ADMIN_WEBHOOK_URL`  | 運営向けチャンネルの Webhook の URL     | 「判定をお願いする」が押されたとき                                                                           |

文面は次のとおりです。メンションは付けません（名前に `@everyone` などが入っていても通知は飛びません）。

- メンバー向け: `◯◯ さんが『タスク名』をクリアしました（+10pt）`
- メンバー向け（お知らせの作成）: `📢 お知らせ「タイトル」が出ました` と、お知らせの詳細へのリンク。本文は送りません
- メンバー向け（タスクの公開）: `🆕 新しいタスク「タイトル」（30 pt）が公開されました` と、タスクへのリンク。説明は送りません
- 運営向け: `◯◯ さんが『タスク名』の判定を待っています` と、運営画面（承認待ちの一覧）へのリンク。リンクは、リクエストを受けたサイト自身の URL から作ります

Webhook の作り方:

1. Discord で通知を送りたいチャンネルの「チャンネルの編集」（歯車）を開く（チャンネルの管理権限が要る）
2. 「連携サービス」→「ウェブフック」→「新しいウェブフック」を押す
3. 名前を付けて「ウェブフック URL をコピー」を押す
4. 手元で試すときは、`apps/web/.dev.vars` に `DISCORD_MEMBER_WEBHOOK_URL=（コピーした URL）` のように書き、`pnpm dev` を起動し直す

URL は `https://discord.com/api/webhooks/（ID）/（トークン）` の形です。この形（`discordapp.com` も可）以外の URL は、設定の間違いとみなして送りません。

- **URL そのものが秘密です。** 知っていれば誰でもそのチャンネルに投稿できます。`.dev.vars` と Cloudflare の秘密情報にだけ置き、リポジトリ・Issue・PR・チャット・ログに貼らないでください。漏れたら、Discord のウェブフックの画面で削除して作り直します。
- `pnpm bootstrap` は、`.dev.vars` がすでにあると上書きしません。前から `.dev.vars` がある人は、`.dev.vars.example` を見て 2 行を自分で足してください（空のままなら送りません）。
- 本番では `apps/web` で `pnpm exec wrangler secret put DISCORD_MEMBER_WEBHOOK_URL` を実行し、聞かれたら URL を貼り付けます（運営向けも同様）。`wrangler.jsonc` の `vars` には書きません。
- 通知は送りっぱなしです。応答を返したあとに送り（`waitUntil`）、5 秒で打ち切ります。失敗しても再送せず、承認も取り消しません（獲得はタイムラインと履歴に残るため）。失敗したときは、URL を含めずに HTTP の状態コードかエラーの種類だけをログに出します。
- 承認の取り消し・非承認と、同時に押されて 409 になった承認では送りません。お知らせの編集・削除、募集終了（`closed`）で作ったタスク、あとから募集中に変えたタスクでも送りません。
- 運営向けの通知は、同じ人・同じタスクについて 10 分に 1 回までに間引きます（判定の依頼と取り下げを繰り返して、通知が大量に届かないように）。間引いても判定の依頼そのものは成功します。間隔は `apps/api/src/tasks/review-notify.ts` の `REVIEW_NOTIFY_INTERVAL_MS` です。
  - 送る前に、`progress.submit_notified_at`（送る権利を取った日時）を、同じ人・同じタスクのどの行にも 10 分以内の値が無いときだけ書く、条件付きの 1 文で書き込みます。書けたときだけ送るので、同時に依頼が来ても送るのは 1 回です。辞退して参加し直しても（別の行になっても）すり抜けられません。
  - 送信に失敗しても日時は戻しません（失敗した通知を、10 分以内に送り直すことはありません）。Webhook の URL が未設定のときは日時も書きません。
  - 運営が非承認にした・承認を取り消したときは、その人・そのタスクの `submit_notified_at` を消します（`resetReviewNotification`）。運営に戻されたあとの出し直しは、10 分以内でも送ります。本人の取り下げ → 再依頼と、辞退 → 再参加 → 依頼は 10 分に 1 回までのままです。運営がメンバーを無効にして参加から外したときは消しません。
  - メンバー向けの通知（承認されたとき）は間引きません。
- 送る処理は `apps/api/src/discord/notify.ts` にあります。

## 画面の構成

| URL                                 | 画面                                                   | 開ける人                                                 |
| ----------------------------------- | ------------------------------------------------------ | -------------------------------------------------------- |
| `/login`                            | ログインページ                                         | 誰でも（ログイン済みの人が開くと、戻り先かホームに移る） |
| `/`                                 | メンバー画面のホーム（みんなの獲得）                   | ログインした人（運営も含む）                             |
| `/ranking`                          | ランキング（急上昇・今週・累計）                       | ログインした人（運営も含む）                             |
| `/me`                               | マイページ（いちばん下に、すべての端末からログアウト） | ログインした人（運営も含む）                             |
| `/users/:userId`                    | ほかのユーザーのページ                                 | ログインした人（運営も含む）                             |
| `/tasks`                            | タスク一覧（種類ごと）                                 | ログインした人（運営も含む）                             |
| `/tasks/:taskId`                    | タスク詳細と、参加・判定依頼・取り下げ・辞退の操作     | ログインした人（運営も含む）                             |
| `/notifications`                    | お知らせの一覧（すべて既読にする）                     | ログインした人（運営も含む）                             |
| `/notifications/:id`                | 運営が書いたお知らせの詳細（運営には編集・削除）       | ログインした人（運営も含む）                             |
| `/admin`                            | 運営画面のホーム                                       | 運営の人                                                 |
| `/admin/submissions`                | 承認待ちの一覧と最近の承認（承認・非承認・取り消し）   | 運営の人                                                 |
| `/admin/submissions/:progressId`    | サイトで提出された内容（承認・非承認）                 | 運営の人                                                 |
| `/admin/tasks`                      | 運営用のタスク一覧（参加者の画面への入口）             | 運営の人                                                 |
| `/admin/tasks/:taskId/participants` | タスクごとの参加者（承認・非承認・取り消し）           | 運営の人                                                 |
| `/admin/tasks/new`                  | タスクの作成                                           | 運営の人                                                 |
| `/admin/members`                    | メンバーの一覧と、無効化・解除                         | 運営の人                                                 |
| `/admin/notifications/new`          | お知らせの作成                                         | 運営の人                                                 |
| `/admin/notifications/:id/edit`     | お知らせの編集                                         | 運営の人                                                 |

- ログインしていない人がページを開くと、ログインページに移ります。ログインのあとは、開こうとしたページに戻ります（「ログイン後の戻り先」）。
- メンバー画面のヘッダーには「タスク」「ランキング」「マイページ」へのリンクが出ます。運営画面では、代わりに「ホーム」「承認待ち」「タスク」「メンバー」へのリンクが出ます。
- ログインしている人には、右上の並びの先頭にお知らせのベルが出ます（メンバー画面と運営画面の両方）。未読があれば件数（10 件以上は「9+」）を出し、押すとお知らせの一覧へ移ります。件数は、アプリを開いたとき・ページを移ったとき・タブが再び見える状態になったときに取り直します（既読の送信の途中は取り直さず、送信がすべて終わってから取り直します。送信の期限は 10 秒）。運営のお知らせの作成は、運営画面のホームの「お知らせ」から行います（運営のナビには出しません）。
- 運営の人には、右上に「運営画面へ」「メンバー画面へ」の切り替えが出ます。運営でない人が `/admin` を開くと、メンバー画面に戻されます。
- ページを足すときは `apps/web/src/pages/` にファイルを作り、`apps/web/src/App.tsx` の一覧に足します。
- 運営用のページは、`App.tsx` の `<Route path="/admin" ...>` の中に足します。たとえば `/admin/reports` なら、`<Route path="reports" element={<AdminReportsPage />} />` を `index` の行の下に書きます。外に書くと、運営でない人にも表示されてしまいます。
- 各ページの先頭には `PageTitle` を 1 つ置きます。ブラウザのタブの名前も、ここで決まります。別のページへ移ったとき（URL のパスが変わったとき）は、見出しにフォーカスを移します。読み込みが終わって見出しの文が変わったときや、クエリだけが変わったときは動かしません。

## 見た目の作り方

見た目は、団体のロゴ（ピンクの桃・緑の葉・黄色のきらめき）の色をもとにした、やわらかい雰囲気にしています。Tailwind CSS を使い、色・書体・影は `apps/web/src/index.css` の `@theme` で自分たちで決めています。

- **色は `index.css` で決めたものだけを使う**: Tailwind もとの色（`blue-500` など）は消してあり、使えるのは次の色だけです。自分で色コードを書かないでください。
  - `ink`（本文の文字）・`ink-muted`（補足の文字）・`cream`（ページの背景）・`sand-50〜600`（区切りや、白の上の薄い面。`sand-600` は入力欄の枠）
  - `pink-50〜900`（主な色。ロゴのピンク `#F09DC1` が `pink-300`。ピンクの上の文字は `pink-900`、白の上のリンクは `pink-700`）
  - `mint`（成長タスク・募集中・完了）・`butter`（承認待ち・1 位）・`amber`（満員）・`red`（エラー）
- **書体**: 日本語は Zen Maru Gothic（`font-sans`。何も書かなければこれ）、ポイントや順位の数字は Fredoka（`font-num`）。どちらも `apps/web/index.html` で Google Fonts から読み込んでいます。
- **形と影**: 白い面は `rounded-3xl bg-white shadow-soft`、ボタンや小さなラベルは `rounded-full` を基本にしています。
- **部品は `apps/web/src/components/` のものを使う**: `Button`（ボタン）、`Card`（枠）、`Notice`（結果や注意の表示）、`PageTitle`（ページの見出し）、`Badge`（状態や種類の小さなラベル）、`Avatar`（ユーザーのアイコン。画像がない人は名前の 1 文字目）、`UserLink`（アイコンと、ユーザーのページへの名前のリンク）、`TextLink`（文中のリンク）、`PointStanding`（累計・今週のポイントと順位）、`PillNav`（丸いタブで表示を切り替えるリンクの並び）、`WeekRankingPanel`（今週のランキングの上位 3 人の小窓）、`Loading`・`LoadError`・`LoadMore`（読み込み中・読み込みの失敗・「もっと見る」。`LoadState.tsx`）、`ConfirmAction`（取り消せない操作の前の、その場の確認）、`ActionResult`（ボタンで行った操作の結果。出たらそこへフォーカスを移す）、`Field`・`SubmitResult`（フォームの入力欄の枠とエラー、送信の結果。`FormField.tsx`・`SubmitResult.tsx`）、`NotificationBell`（ヘッダーのお知らせのベル）。
- **日時・ポイント・順位・名前の書き方は `apps/web/src/format.ts` の関数を使う**: 日時は端末に関係なく日本時間で出します（`formatDateTime`）。順位がないときの「なし」もここで決めています。ポイントを画面に出すときは `Points`（`components/Points.tsx`）を使うと、見える「10pt」に読み上げ用の「10ポイント」が添えられます。名前は `displayName` を通します（表示名が見えない文字だけならユーザー名にし、文字の向きを変える制御文字を取り除きます）。
- **URL から来た ID は `apps/web/src/ids.ts` の `isId` で形を確かめてから API に渡す**: hono の `hc` は `param` をエンコードせずにパスへ埋め込むので、`..%2F` のような値で別の API を呼べてしまいます。英数字・`_`・`-` だけの 64 文字以内（UUID も、手元の D1 に入れた `test-member-1` のような ID も通る）でなければ、API を呼ばずに「見つかりません」を出します。
- **API から読む処理は `useLoad`、「もっと見る」は `usePagedList` を使う**（`apps/web/src/`）: 読み込み中・失敗・古い応答の扱いと、二重送信の防止をまとめています。API の失敗は `api.ts` の `responseError` で例外にすると、401（ログインの期限切れ）のときに `LoadError`・`LoadMore` が「ログインし直す」案内を出します。
- **ボタンの使い分け**: 塗り（`solid`）はそのページでいちばん大事な操作に 1 つだけ。その次はアウトライン（`outline`）、補助的な操作はテキスト（`text`）。ほかの人の状態やポイントを変える、取り返しのつきにくい操作の確定には赤（`danger`。`ConfirmAction` の `danger` で指定）。
- **色だけで伝えない**: エラーや成功は、色に加えて言葉でも伝えます（`Notice` の `title`）。
- **ロゴ**: `apps/web/public/logo.png`（ヘッダーとログインページ）と `favicon.png`（タブのアイコン）にあります。

## ログインと権限のしくみ

- ログインした人は全員メンバーです。運営は、メンバーの機能に加えて運営用の機能も使えます。
- 運営だけが使える API は、`apps/api/src/index.ts` の `adminRoutes` に足します。URL は `/api/admin/` 以下になり、運営以外は断られます。
- ログインが必要な API には `requireUser` を付けます（`apps/api/src/auth/session.ts`）。
- ログイン中のユーザーは、API の中で `c.var.user` から取れます。未ログインなら `null` です。
- 画面のリンクを隠すだけでは守れません。権限の判定は必ず API 側で行います。
- GitHub のアカウントがあれば誰でもログインしてメンバーになれます。関係のない人は、運営が無効にして外します（「メンバーの無効化」）。
- GitHub の表示名は、ログインのたびに整えてから保存します（`packages/shared` の `sanitizeProfileName`）。制御文字と、文字の向きを変える制御文字を取り除き、空や見えない文字だけになったら `NULL` にします（画面ではユーザー名を出します）。
- 本文（JSON）を受け取る API には、`validator("json")` より前に `jsonBodyLimit`（`apps/api/src/body-limit.ts`）を付けます。64KB を超える本文は 413（`{ ok: false, error: "payload_too_large" }`）で断ります（Content-Length で分かるときは、本文を読まずに断ります）。
- 書き込みの API と、ログインの開始・戻りには、レート制限がかかっています（「レート制限」）。
- セキュリティヘッダー（Content-Security-Policy など）は、画面と静的ファイルには `apps/web/public/_headers`、`/api` には `apps/api/src/index.ts` の `secureHeaders` で付けます。外から読み込むもの（フォント・画像など）を増やしたら、`_headers` の Content-Security-Policy にも足してください。`_headers` は Cloudflare の静的アセットが読むファイルで、`pnpm dev` では効きません（`pnpm build` のあとの `vite preview` では効きます）。

### レート制限

Workers の Rate Limiting バインディングで、短いあいだに同じ人（同じ IP）から来る要求の数を抑えます（#44）。処理は `apps/api/src/rate-limit.ts`、上限は `apps/web/wrangler.jsonc` の `ratelimits` にあります。

| 対象                                                                      | 数え方                                       | 上限                   | 超えたとき                                 |
| ------------------------------------------------------------------------- | -------------------------------------------- | ---------------------- | ------------------------------------------ |
| 書き込み（`/api/*` の POST・PATCH・PUT・DELETE。ログアウトの 2 つを除く） | ログイン中の人ごと                           | 60 秒に 30 回          | 429 `{ ok: false, error: "rate_limited" }` |
| ログインの開始（`/api/auth/login`）と戻り（`/api/auth/callback`）         | IP（`CF-Connecting-IP`）ごとに、2 つを別々に | それぞれ 60 秒に 30 回 | `/login?login_error=rate_limited` へ戻す   |

- そのほかの GET は数えません。
- ログアウト（`POST /api/auth/logout`）と全端末ログアウト（`POST /api/auth/logout-all`）は数えず、上限に達していてもできます。セッションを盗まれたとき、盗んだ側が枠を埋めて、持ち主が全端末ログアウトで締め出せなくなるのを防ぐためです。
- ログインの開始と戻りは別々に数えます（ログイン 1 回で両方を 1 回ずつ使います）。戻りを止めたときは、ログインの途中の Cookie（`oauth_tx`・`oauth_next`）を消してからログインページへ戻します。
- 書き込みは、`loadUser` と `requireAdmin` のあとで数えます。未ログインの書き込みは数えず、今までどおり 401 を返します（運営の API に運営でない人が書き込んだときの 403 も同じ）。運営もメンバーと同じ上限です。
- 429 には `Retry-After: 60` を付けます。画面は、どの操作でも「操作が多すぎます。少し待ってからもう一度お試しください。」と出します（`apps/web/src/api.ts` の `RATE_LIMITED_MESSAGE`）。
- `CF-Connecting-IP` は、本番では Cloudflare が必ず付け直すので、利用者は書き換えも削除もできません。手元の `pnpm dev` では、Miniflare が接続元の IP が分かるときに付けます。無い要求は、素通しにせず 1 つの枠（`login:ip:unknown`・`callback:ip:unknown`）でまとめて数えます。
- 数え方は Cloudflare の拠点ごとのおおよその値です。上限を少し超えて通ることがあり、厳密な上限ではありません（連打や、参加と辞退の往復を抑えるためのものです）。
- バインディングが無い環境（API のテストなど）では制限しません。判定が例外を投げたときもログに残して通します（レート制限の障害で全員の操作が止まらないように）。
- 手元の `pnpm dev` では、Cloudflare には問い合わせず、手元（Miniflare）で数えます。本番の回数とは共有しません。上限は本番と同じなので、手元で 1 分に 30 回より多く書き込むと 429 になります。手元の枠は、時計の分の境目（:00 秒）で切り替わります（境目をまたぐと、続けて 30 回より多く通ることがあります）。
- バインディングの名前（`WRITE_RATE_LIMITER`・`AUTH_RATE_LIMITER`）を変えるときは、`wrangler.jsonc` と `apps/api/src/rate-limit.ts` の両方を変えます。ずれると本番で黙って素通しになるので、`apps/api/test/rate-limit.test.ts` が設定ファイルを読んで比べています。
- `namespace_id` は、Cloudflare のアカウントの中で、ほかの Worker の値と重ならない整数にします（同じ値のバインディングどうしは回数を共有します）。本番のアカウントで重なるときは `wrangler.jsonc` の値を変えます。
- 参加と辞退を繰り返すと `progress` の外れた（`released`）行が増えていきます。レート制限は増える速さを抑えるだけで、行の掃除はしていません。

### セッション

ログインすると、セッションの Cookie を発行し、DB の `sessions` にその値の SHA-256 を入れます（`apps/api/src/auth/session.ts`）。

- 使わなければ 14 日で切れます。使えば延びますが、最長でもログインから 60 日です（`sessions.created_at` から数えます）。60 日を過ぎたら、もう一度ログインします。
- 延長は `loadUser` で行います。新しい期限（いま + 14 日と、ログイン + 60 日の早いほう）が今の期限より 1 日以上長いときだけ書き込むので、書き込みは 1 日 1 回までです。今の期限を `WHERE` に入れて書き込むので、同時に来たリクエストのうち延ばすのは 1 つだけです。延ばしたら、Cookie の `Max-Age` も残りの秒数で付け直します。延長は 1 日以上延びるときだけなので、実際の期限は 14 日・60 日より最大 1 日ほど早く切れることがあります。
- Cookie の名前は、https では `__Host-session`（`Secure`・`Path=/`・`Domain` なし）、http の手元では `session` です（http では `Secure` を付けられず、`__Host-` の名前が使えないため）。読むのも、その環境の名前だけです。どちらも `HttpOnly`・`SameSite=Lax` です。発行・延長・削除は `session.ts` の 1 か所で行い、同じ属性を使います。
- ログアウトやログインの応答で Cookie を発行・削除したときは、延長の Cookie を付けません（1 つの応答に同じ名前の `Set-Cookie` を 2 つ載せない）。

| URL                         | すること                                                                                                                              |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/auth/login`       | GitHub の同意画面へ送る（`?next=` で戻り先）                                                                                          |
| `GET /api/auth/callback`    | GitHub からの戻り先。成功したらセッションを作り、戻り先かホームへ移る                                                                 |
| `POST /api/auth/logout`     | この端末のセッションを消し、Cookie を消す                                                                                             |
| `POST /api/auth/logout-all` | すべての端末からログアウト。本人のセッションを（この端末のものも含めて）すべて消し、Cookie を消す。ログインが必要（未ログインは 401） |
| `GET /api/auth/me`          | ログイン中の自分。未ログイン（無効にされた人も含む）なら `user` が `null`                                                             |

マイページ（`/me`）のいちばん下の「すべての端末からログアウト」から、確認を挟んで `POST /api/auth/logout-all` を呼びます。成功したら、ログアウトしたときと同じく、戻り先を付けずにログインページへ移ります。

### ログイン後の戻り先

ログインしていない人がページを開くと、画面はいまの場所（パス・クエリ・`#`）を `/login?next=…` に載せ、「GitHub でログイン」は `/api/auth/login?next=…` を開きます。ログインに成功すると、その場所に戻ります。ログインの期限切れの「ログインし直す」も同じです。ログアウトしたときは付けません。

- `next` は外のサイトへ飛ばす（オープンリダイレクト）のに使われうるので、`packages/shared` の `safeNextPath` で確かめ、画面と API の両方でこの関数を通します。`/` で始まる 512 文字以内の相対パスで、制御文字・空白・`\` を含まず、URL として解析しても同じサイトの中を指し、`//`・`/api/`・`/login` でないものだけを使います（`%2F` などで書いたものはデコードしても確かめます）。使えない値はホーム（`/`）にします。
- API は `next` を、state の Cookie（`oauth_tx`）とは別の Cookie（`oauth_next`。`Path=/api/auth`、10 分、HttpOnly、SameSite=Lax）に入れます。GitHub に渡す `redirect_uri` や `state` には入れません。コールバックでは Cookie の値をもう一度確かめてから移り、成否にかかわらず Cookie を消します。
- ログインに失敗したとき（`/login?login_error=…`）は、戻り先を引き継ぎません。

### メンバーの無効化

運営は、運営の画面の「メンバー」（`/admin/members`）から、メンバーを無効にできます。

- 無効にした人はログインできません（ログインページに「このアカウントは無効になっています」と出ます）。持っていたセッションも使えなくなります。判定は `apps/api/src/auth/session.ts` の `loadUser` で行うので、ルートごとに確かめる必要はありません。
- 無効にすると、その人のセッションをすべて消し、参加中・承認待ちの参加を外れ（`released`、理由は `admin`）にします。定員はその分空きます。獲得済みのポイント（台帳）と、完了した参加の記録は残り、ランキングなどの表示も変わりません。
- 自分自身は無効にできません。ほかの運営は無効にできます。
- 有効に戻すと、またログインできます。外れた参加は戻りません。
- 運営が全員無効になって画面から戻せなくなったときは、DB を直接書き換えて有効に戻します。`apps/web` で次を実行します（`123456` は戻したい人の GitHub の数値 ID。「GitHub ログインの設定」の調べ方を参照）。手元の DB は `--local`、本番の DB は `--remote` を付けます。

  ```sh
  pnpm exec wrangler d1 execute momopo-db --local --command "UPDATE users SET disabled_at = NULL WHERE github_id = 123456"
  ```

  `momopo-db` は `apps/web/wrangler.jsonc` の `database_name` です。戻した人は、次のログインから使えます。

- 再ログインしても無効は解けません（ログインで更新するのは GitHub のユーザー名・表示名・アイコンと、`ADMIN_GITHUB_IDS` による運営のフラグだけです）。

## ポイントを読む API

ポイントは台帳（`point_entries`）から毎回集計して返します。合計や順位は保存していません。どれもログインが必要です。応答の形は `packages/shared/src/index.ts` の zod スキーマ（`rankingResponseSchema` など）にあり、画面からは `apps/web/src/api.ts` の `client` で型付きで呼べます。

ページ分けをしない一覧（ランキング、タスク一覧、運営の承認待ち・参加者）は、`packages/shared` の `LIST_LIMIT`（200 件）までを返し、それを超えて切り捨てたかどうかを `truncated` で返します。画面は `truncated` が true のとき、一覧のそばに「上位 200 人までを表示しています。」のような案内を出します。

ランキングは本人の順位を全員の中から求めるため、毎回台帳の全体を集計しています。重くなったら、本人の順位は「自分より合計が多い人の数」だけを数える問い合わせに分けます。

| URL                                       | 返すもの                                                                                                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/ranking?period=week`            | 今週のランキング（合計 1 以上の人だけ。同点は同じ順位。上位 200 人まで）と、自分の順位・合計（200 位より下でも全員の中の順位）                                         |
| `GET /api/ranking?period=total`           | 累計のランキング。形は今週と同じ                                                                                                                                       |
| `GET /api/ranking/rising`                 | 急上昇（今週の合計 − 先週の合計 が大きい順に 3 人）                                                                                                                    |
| `GET /api/timeline?cursor=…`              | 全員の有効な獲得を新しい順に 30 件ずつ                                                                                                                                 |
| `GET /api/me/summary`                     | マイページ用。自分の情報・合計と順位・取り組み中のタスク・運営に取り消された参加（30 日以内、新しい順に 20 件まで、理由なし）・獲得履歴（取り消しも含む）の 1 ページ目 |
| `GET /api/me/history?cursor=…`            | 自分の獲得履歴の続き                                                                                                                                                   |
| `GET /api/users/:userId`                  | ほかの人のページ用。名前・アイコン・合計と順位・有効な獲得履歴の 1 ページ目だけ                                                                                        |
| `GET /api/users/:userId/history?cursor=…` | ほかの人の獲得履歴の続き                                                                                                                                               |

- 週は日本時間の月曜 0:00 から次の月曜 0:00 の手前までです（`apps/api/src/points/week.ts`）。
- 続きを取るときは、応答の `nextCursor` をそのまま `cursor` に渡します。`nextCursor` が `null` なら続きはありません。

## お知らせ（通知）の API

ベル（お知らせ）に入る通知を読むための API です（#61）。どれもログインが必要です（未ログインは 401）。ルートは `apps/api/src/notifications/routes.ts`、SQL は `apps/api/src/notifications/queries.ts`、応答の形は `packages/shared/src/index.ts` の `notificationListResponseSchema` などにあります。

| URL                                   | すること                                                                              |
| ------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /api/notifications?cursor=…`     | 自分に見える通知（全員向けと自分あて）を新しい順に 20 件ずつ。`{ items, nextCursor }` |
| `GET /api/notifications/unread-count` | 未読の件数 `{ count }`。100 件で切る（100 は「100 件以上」）                          |
| `GET /api/notifications/:id`          | 運営が手で書いたお知らせ 1 件（タイトル・本文・日時・既読か）。GET では既読にしない   |
| `POST /api/notifications/:id/read`    | 1 件を既読にする（種類は問わない）。すでに既読でも 200                                |
| `POST /api/notifications/read-all`    | すべて既読にする。本文は受け取らない                                                  |

- 通知は 6 種類です。全員向けは、運営が書いたお知らせ（`announcement`）と新しいタスクの公開（`task_published`。募集中で作ったときだけ）。自分あては、承認（`approved`）・非承認（`rejected`）・参加から外された（`removed`）・承認の取り消し（`reversed`）です。本人による辞退とメンバーの無効化では作りません。
- 一覧の 1 件は `{ id, kind, title, points, taskId, createdAt, read }` です。書いた運営・宛先・本文は返しません。
- 詳細は `announcement` だけを返します。自動の通知の ID、ほかの人あての ID、ない ID は、どれも同じ 404 `not_found` です。既読（`POST …/read`）も、ほかの人あてとない ID は 404 です。
- 並び・続きのカーソル・既読の境界には、通知に DB が振る通し番号（`seq`）を使います。日時は表示にだけ使います。`nextCursor` は中身を解釈せず、そのまま `cursor` に渡します。形が違えば 400 `invalid_cursor` です。
- 初めてログインする前に出た全員向けの通知と、自分が書いたお知らせ・自分が作ったタスクの公開は、最初から既読の扱いです。
- 「すべて既読」は、その時点で最後に書き込まれた通知の番号を `users.notifications_read_seq` に入れます。そのあとに書き込まれた通知は必ず未読で残ります。

## 運営のタスク API

運営がタスクを作成・編集・削除するための API です。URL は `/api/admin/` 以下で、運営以外は断られます（未ログインは 401、メンバーは 403）。入力の形は `packages/shared/src/index.ts` の `createTaskSchema`・`updateTaskSchema`、応答の形は `taskSchema` にあり、ルートは `apps/api/src/tasks/admin-routes.ts`、編集の書き込みは `apps/api/src/tasks/task-edit.ts` にあります。

| URL                               | すること                                                                                                                                                 |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/admin/tasks`           | 作成。全項目と種類（`type`）が必要。締め切りはいまより後だけ。201 で作ったタスク。募集中（`open`）で作ると、全員向けの「新しいタスクの公開」の通知を作る |
| `PATCH /api/admin/tasks/:taskId`  | 編集（部分更新）。送った項目だけを変え、省いた項目は変えない。200 で編集後のタスク                                                                       |
| `DELETE /api/admin/tasks/:taskId` | 削除。台帳に 1 行でも記録があれば消さない（409 `has_point_entries`）。204                                                                                |

- 編集では、定員（`capacity`）と締め切り（`closesAt`）に `null` を送ると「なし」に戻ります。何も送らない `{}`、知らない項目、種類（`type`。作成後は変えられない）は 400 `invalid_input` です。
- 成長タスクは定員・締め切りを持てません。編集では、送った値と DB の今の値を合わせた結果で確かめます（成長タスクに定員だけを送ると 400）。
- 編集では締め切りを過去にもできます（その場で締め切る操作）。作成の「締め切りはいまより後だけ」は編集には当てはまりません。
- 編集は「今の値を読む → 確かめる → 読んだときの更新日時（`updatedAt`）のままなら書く」の順に行います。あいだに別の編集が入っていたら何も変えずに 409 `edit_conflict`、タスクが消されていたら 404 `not_found` を返します。守るのはこのサーバーの中の「読む → 書く」のあいだだけで、古い画面から送られた編集は見分けません。
- 編集のたびに `updatedAt` は必ず前の値より進みます（同じミリ秒なら 1 ミリ秒後にします）。

## 運営の承認 API

運営が判定の依頼（承認待ち）を承認・非承認し、間違えた承認を取り消すための API です。URL は `/api/admin/` 以下で、運営以外は断られます（未ログインは 401、メンバーは 403）。応答の形は `packages/shared/src/index.ts` の `adminSubmissionsResponseSchema` などにあり、ルートは `apps/api/src/tasks/admin-approval-routes.ts` にあります。

| URL                                              | すること                                                                                                                                   |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/admin/submissions`                     | 承認待ちの参加を、判定の依頼が古い順に 200 件まで返す（誰が・どのタスク・いつ参加・いつ依頼）                                              |
| `GET /api/admin/recent-grants`                   | 最近の承認（取り消されていない付与）を新しい順に 20 件。取り消しに使う付与の行の ID を含む                                                 |
| `GET /api/admin/tasks/:taskId/participants`      | タスクの参加者（参加中・承認待ち・完了）を参加した順に 200 人までと、募集の状態の理由。完了には付与の行の ID と点数                        |
| `GET /api/admin/progress/:progressId/submission` | 提出物の詳細（進捗・提出した人・タスク・提出物・付与）。提出物は承認待ち・完了のときだけ返す                                               |
| `POST /api/admin/progress/:progressId/approve`   | 承認。承認待ちだけを完了にし、台帳にその時点の配点で付与の行を足す。サイトで提出するタスクは本文 `{ submissionRevision }` で読んだ版を送る |
| `POST /api/admin/progress/:progressId/reject`    | 非承認。参加中・承認待ちを外れ（`released`、理由は `admin`）にする。台帳には触らない。本文 `{ reason }` は任意                             |
| `POST /api/admin/point-entries/:entryId/reverse` | 承認の取り消し。指定した付与の行の符号を反転した行を足し、進捗を承認待ちに戻す                                                             |

- 断るときは `{ ok: false, error }` を返します。`error` は、対象がない `not_found`（404）、自分の分の `own_progress`（403）、状態が変わっていた `invalid_state`（409）、同じ人・同じタスクに有効な付与がある `already_granted`（409）、取り消し済みの `already_reversed`（409）、付与ではない行を指定した `not_reversible`（409）、承認のときに提出物の版が送った版と違う `submission_changed`（409）です。
- 運営は、自分の分を承認・非承認・取り消しできません。
- 非承認の本文 `{ "reason"?: string | null }` は、外されたメンバーに見せる理由です（#65。`adminRejectBodySchema`）。本文なし・`{}`・空や空白だけは理由なしとして通ります。前後の空白を除いて 200 文字まで、改行は使えます。200 文字を超える・使えない文字がある・`reason` が文字列でも `null` でもない・オブジェクトでない本文は 400 `invalid_input`、JSON として読めない本文は 400 `invalid_json`、JSON でない Content-Type で本文を送ると 415 です。理由は状態と同じ 1 つの条件付き UPDATE で `progress.released_note` に書くので、承認や辞退に先を越されて 409 になったときは残りません。あとから変えられません。
- 承認と取り消しは、「条件付きで台帳に行を足す → 足せたときだけ進捗を変える」を 1 回の `batch()` で行います。2 人が同時に押しても、台帳に入るのは 1 行だけで、もう 1 人には 409 が返ります。
- 承認が成功すると、メンバー向けの Discord チャンネルに通知を送ります（「Discord 通知の設定」）。
- 承認・非承認・取り消しが成功すると、同じ `batch()` の中で本人あての通知（ベル）を 1 件作ります（`approved`、承認待ちからの非承認は `rejected`、参加中からは `removed`、`reversed`）。断られた操作では作りません。
- 判定の依頼の日時は `progress.updated_at` です。承認を取り消して承認待ちに戻った参加では、取り消した日時になります。

## 運営のお知らせ API

運営がお知らせを手で書くための API です（#61）。URL は `/api/admin/` 以下で、運営以外は断られます（未ログインは 401、メンバーは 403）。入力の形は `packages/shared/src/index.ts` の `announcementInputSchema`、応答の形は `adminAnnouncementSchema` にあり、ルートは `apps/api/src/notifications/admin-routes.ts` にあります。

| URL                                   | すること                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------ |
| `POST /api/admin/notifications`       | 作成。`{ title, body }`。保存した時点で全員に出る。201 で作ったお知らせ              |
| `PATCH /api/admin/notifications/:id`  | 編集（タイトルと本文の両方を送る置き換え）。200 で編集後のお知らせ。未読には戻さない |
| `DELETE /api/admin/notifications/:id` | 削除。行ごと消える。204                                                              |

- タイトルは 1〜50 文字、本文は 1〜3000 文字で、タスクのタイトル・説明と同じ決まりです（本文は改行を使えます）。知らない項目は 400 `invalid_input`、JSON でない本文は 415、64KB を超える本文は 413 です。
- 運営の全員が、ほかの運営が書いたものも編集・削除できます。編集は後から送ったほうが勝ちます。
- 編集・削除は手で書いたお知らせだけです。自動の通知の ID とない ID は 404 `not_found` です。
- 書いた運営は応答に含めません（DB の `created_by` には入れます）。

## 運営のメンバーの API

運営がメンバーの一覧を見て、無効にしたり有効に戻したりするための API です（「メンバーの無効化」）。URL は `/api/admin/` 以下で、運営以外は断られます（未ログインは 401、メンバーは 403）。応答の形は `packages/shared/src/index.ts` の `adminMembersResponseSchema`・`adminMemberActionResponseSchema` にあり、ルートは `apps/api/src/users/admin-member-routes.ts` にあります。

| URL                                       | すること                                                                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/admin/members`                  | ログインしたことのある人を、最初にログインした順に全員返す（運営かどうか `isAdmin`、無効にした日時 `disabledAt` を含む） |
| `POST /api/admin/members/:userId/disable` | 無効化。同じ `batch()` で、その人の全セッションを消し、参加中・承認待ちの参加を外す（理由は `admin`）。台帳には触らない  |
| `POST /api/admin/members/:userId/enable`  | 解除。無効にした日時を消す                                                                                               |

- 断るときは `{ ok: false, error }` を返します。`error` は、対象がない `not_found`（404）、自分自身を無効にしようとした `cannot_disable_self`（400）、すでに無効な `already_disabled`（409）、無効になっていない人を解除しようとした `not_disabled`（409）です。
- 自分自身かどうか・すでに無効かどうかは、書き込みの条件（`WHERE`）に入れています。セッションの削除と参加を外すのは「その人が無効で、操作した運営本人ではない」ときだけなので、自分自身や存在しない ID を指定して断られたときは何も消えません。
- すでに無効な人をもう一度無効にすると、409（`already_disabled`）を返しますが、後始末（セッションの削除と参加を外すこと）はもう一度流れます。無効な人に残ったセッションや参加を消すだけなので、害はありません。
- 参加・判定の依頼・取り下げ・辞退の書き込みにも「本人が有効」を条件に入れています（`apps/api/src/tasks/participation.ts`）。リクエストの途中で無効にされた人は、書き込めずに 401 になります。
- 無効にした日時（`disabledAt`）は、この運営向けの API だけが返します。メンバー向けの `userSchema`・`publicUserSchema` には入れません。

## タスクの参加の流れ（メンバーの API）

どれもログインが必要です（未ログインは 401）。運営もメンバーとして参加できます。ルートは `apps/api/src/tasks/routes.ts`、参加と状態の変更は `apps/api/src/tasks/participation.ts` にあります。

| 操作                   | API                                                  | 押せる状態                         | 成功したとき                                          |
| ---------------------- | ---------------------------------------------------- | ---------------------------------- | ----------------------------------------------------- |
| 一覧                   | `GET /api/tasks`                                     | —                                  | `{ items, truncated }`。タスクを新しい順に 200 件まで |
| 詳細                   | `GET /api/tasks/:taskId`                             | —                                  | タスク 1 件と、運営に外された知らせ `adminRelease`    |
| やります / 挑戦する    | `POST /api/tasks/:taskId/participation`              | 未参加（外れたあとも可）で、募集中 | 201。自分の進捗（`in_progress`）                      |
| 判定をお願いする       | `POST /api/tasks/:taskId/participation/submission`   | 参加中                             | 自分の進捗（`submitted`）                             |
| 提出した内容を直す     | `PUT /api/tasks/:taskId/participation/submission`    | 承認待ち（サイトで提出するタスク） | 提出物（`revision` が 1 増える）                      |
| 判定の依頼を取り下げる | `DELETE /api/tasks/:taskId/participation/submission` | 承認待ち                           | 自分の進捗（`in_progress`）                           |
| 辞退する               | `DELETE /api/tasks/:taskId/participation`            | 参加中・承認待ち                   | 自分の進捗（`released`・本人）                        |

- 一覧・詳細は `packages/shared` の `memberTaskSchema` の形で返します。タスクの項目に加えて、参加人数 `participantCount`（参加中・承認待ち・完了の合計）、募集の状態 `recruitmentStatus`（`open` / `closed`）とその理由 `closedReasons`（`manual` 手動で終了 / `deadline_passed` 締め切りを過ぎた / `capacity_reached` 満員）、自分の外れていない進捗 `myProgress`（参加の API が返すのと同じ形。外れたあと・未参加なら `null`）が入ります。
- 詳細だけは `memberTaskDetailSchema` の形で、`adminRelease`（`{ releasedAt, note }` か `null`）を足して返します。自分のそのタスクでの直近の参加が運営に外されたもの（非承認・参加から外す・メンバーの無効化）で、外されてから 720 時間（30 日）以内のときだけ入ります。参加し直すと消え、そのあと自分で辞退しても戻りません。`note` は運営が書いた理由（なければ `null`）で、本人以外には返しません（一覧・`/api/users/:userId`・運営の API にも出しません）。
- タスクを作るのは運営だけなので、一覧・詳細は作成者（`createdBy`）を返しません。返すと誰が運営か分かってしまうためです（#28 の 6 節）。作成者は運営向けの作成・編集 API（`taskSchema`）だけが返します。
- 参加などの操作の応答は自分の進捗（`myProgressSchema`）だけです。画面は、成功したら詳細を読み直して参加人数や募集の状態を更新します。
- 成長タスクの提出のしかた `submissionMethod` は `discord`（既定）か `site`（作成後は変えない）。`site` の判定依頼は本文 `{ body }`（Markdown、3000 文字まで）が必須で、`discord` では本文を送れません（400）。提出物は辞退・非承認・メンバーの無効化・タスクの削除で消え、取り下げ・承認の取り消しでは残ります。詳細の `submission` は自分の外れていない進捗の提出物（なければ `null`）です。
- 募集中かどうかは、一覧・詳細も参加の API も、運営の参加者の API（`closedReasons`）も `closedReasonsOf`（`apps/api/src/tasks/recruitment.ts`）で決めます。参加の SQL の条件（`participation.ts`）と食い違わないことは `apps/api/test/member-tasks.test.ts` で確かめています。片方を変えたら、もう片方も合わせます。
- 募集終了・締め切り・満員で止まるのは新しい参加だけです。参加済みの人の判定依頼・取り下げ・辞退は続けられます。
- 判定依頼が成功すると（取り下げてから依頼し直したときも）、運営向けの Discord チャンネルに通知を送ります（「Discord 通知の設定」）。ただし同じ人・同じタスクでは 10 分に 1 回までです（運営が非承認にした・承認を取り消したあとの出し直しは、10 分以内でも送ります）。409 で状態が変わらなかったときは送りません。
- 断るときは `{ "ok": false, "error": "…" }` を返します。404 は `not_found`。409 は `already_participating`（参加中・承認待ち。`status` つき）、`already_completed`（完了済み）、`not_recruiting`（募集していない。`closedReasons` つき）、`not_participating`（参加していない）、`invalid_transition`（いまの状態ではできない操作。`status` つき）です。

## コマンド

| コマンド                | すること                                                                                                           |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `pnpm bootstrap`        | 最初のセットアップ。依存のインストール、`.dev.vars` の作成、ローカル DB へのテーブル作成                           |
| `pnpm dev`              | 開発サーバーを起動する。画面・API・ローカルの DB が 1 つのコマンドで立ち上がる                                     |
| `pnpm test`             | 全パッケージのテストを 1 回実行する（Vitest）。書き方は「テスト」を見てください                                    |
| `pnpm typecheck`        | 全パッケージの型チェック                                                                                           |
| `pnpm lint`             | コードの書き方の誤りを調べる（oxlint）                                                                             |
| `pnpm lint:fix`         | `pnpm lint` の指摘のうち、自動で直せるものを直す                                                                   |
| `pnpm fmt`              | コードの見た目を整える（oxfmt）。空白・改行のほか、`package.json` の項目や Tailwind CSS のクラスの順番も並べ替える |
| `pnpm fmt:check`        | 整っていないファイルがないかを調べるだけで、ファイルは変えない                                                     |
| `pnpm build`            | 本番用のビルド                                                                                                     |
| `pnpm db:generate`      | `apps/api/src/db/schema.ts` の変更から、マイグレーションの SQL を作る                                              |
| `pnpm db:migrate:local` | ローカルの DB にマイグレーションを適用する（`pnpm dev` の起動時にも自動で行う）                                    |

`pnpm setup` は pnpm 自体のコマンドなので、このリポジトリでは `pnpm bootstrap` という名前にしています。

## lint と整形

PR を作ると、GitHub Actions が `pnpm lint`、`pnpm fmt:check`、`pnpm typecheck`、`pnpm test` を自動で実行します。どれかが失敗すると、PR に ✕ が付きます。

PR を出す前に、手元で次の 4 つを実行しておくと確実です。`main` を取り込んだあとは、衝突があれば先に直し、`pnpm install` を実行してから行います。

```sh
pnpm fmt
pnpm lint
pnpm typecheck
pnpm test
```

- **`fmt:check` が失敗したとき**: `pnpm fmt` を実行して、変わったファイルをコミットします。
- **`lint` が失敗したとき**: 表示されたファイルと行を直します。`pnpm lint:fix` で直るものもあります。ルールを無効にして消すのは、ほかの人に相談してからにします。
- **VS Code を使う場合**: リポジトリのフォルダをそのまま開くと、推奨の拡張機能（Oxc）を入れるよう表示されます。入れると、保存したときに自動で整形されます。

設定は `.oxlintrc.json`（lint）と `.oxfmtrc.json`（整形）にあります。oxlint と oxfmt はバージョンを固定しています。上げるときは、専用の PR で `pnpm fmt` と `pnpm lint` をやり直します。

## テスト

テストには [Vitest](https://vitest.dev/) を使っています。`pnpm test` で全パッケージのテストが 1 回ずつ走り、終わると結果が表示されます。開発サーバー（`pnpm dev`）を起動しておく必要はありません。

1 つのパッケージだけ動かすときは、`pnpm --filter @app/api test` のようにパッケージ名を付けます。ファイルを保存するたびに動かし直したいときは、そのパッケージのフォルダで `pnpm exec vitest` を実行します（Ctrl + C で止まります）。

### どこに置くか

| 何のテスト                          | 置き場所                                     | 動く環境                           |
| ----------------------------------- | -------------------------------------------- | ---------------------------------- |
| 共有のスキーマ（`packages/shared`） | テストしたいファイルの隣に `◯◯.test.ts`      | Node.js                            |
| API（`apps/api`）                   | `apps/api/test/◯◯.test.ts`                   | Workers と同じ環境 + テスト用の D1 |
| 画面（`apps/web`）                  | テストしたい部品やページの隣に `◯◯.test.tsx` | jsdom（ブラウザの代わり）          |

ファイル名が `.test.ts`（画面は `.test.tsx` も）で終わっていないと、テストとして読み込まれません。

### API のテストの書き方

- テスト用の D1 は、テストファイルごとに空の状態から始まり、`apps/api/drizzle/` のマイグレーションが自動で流れます。手元の開発用の DB（`apps/web/.wrangler/`）には触りません。
- 同じファイルの中のテストは、DB を共有します。前のテストで作ったデータが残るので、一覧のテストでは件数ではなく「作ったものが含まれるか」で確かめます。
- API は `apps/api/test/helpers.ts` の道具で呼びます。

```ts
import { loginAsAdmin, loginAsMember, send, sendJson } from "./helpers";

// 運営としてログインし、タスクを作る
const { cookie } = await loginAsAdmin();
const res = await sendJson("POST", "/api/admin/tasks", { title: "…" /* ほかの項目 */ }, cookie);
expect(res.status).toBe(201);

// メンバーとして一覧を見る。cookie を渡さなければ未ログインになる
const member = await loginAsMember();
const list = await send("GET", "/api/tasks", member.cookie);
```

- `loginAsMember()` と `loginAsAdmin()` は、呼ぶたびにユーザーを 1 人作ってログインした状態にし、`cookie`（そのまま Cookie ヘッダーに入れる値）と `user`（作ったユーザーの行）を返します。
- `sendJson` は `Content-Type: application/json` を自動で付けます。自分で `request` を使って JSON を送るときは、これを忘れると、タスクの作成・編集の API は 415（`unsupported_media_type`）を返します。
- タスクの作成 API は、いまより前の締め切りを断ります。テストで使う締め切りは `Date.now()` からの相対で作ります（決まった日付はいずれ過去になります）。締め切りを過ぎたタスクが要るときは、作ったあとに DB で `closes_at` を書き換えます（`apps/api/test/participation.test.ts` の `createTask`）。
- DB を直接見たいときは、`import { env } from "cloudflare:workers"` の `env.DB` を Drizzle に渡します。
- 進捗の行は、メンバーの API（`/api/tasks/:taskId/participation` など）で作るほか、`helpers.ts` の `insertProgress` で DB に直接入れることもできます（完了など、メンバーの API だけでは作れない状態から始めるとき）。台帳の行は、承認・取り消しの API で作るほか、`insertGrant`（付与）、`insertReversal`（取り消し）で直接入れることもできます。`insertGrant` と `insertReversal` は、最後の引数で `createdAt`（日時）を指定できます。一覧の上限（200 件）を試すときのように多くの行が要るときは、`insertMany` でまとめて入れます（D1 のバインド変数の上限に収まるよう分けて、1 回の batch で流します）。
- 日時で結果が変わる API（ランキングなど）は、`points-helpers.ts` の `freezeTime` で「いま」を固定して試します。`login()` より先に呼びます（セッションの期限が「いま」から決まるため）。
- テスト用の bindings には Discord の Webhook の URL を入れていないので、承認のテストから通知は送られません。通知を試すときは、`apps/api/test/discord-approval-notify.test.ts` のように、リクエストごとに URL を足した env を渡し、`globalThis.fetch` を `vi.spyOn` で差し替えます。本物の Discord には送らないでください。
- テスト用の bindings にはレート制限のバインディングも入れていないので、ふだんのテストでは制限されません。制限を試すときは、`apps/api/test/rate-limit.test.ts` のように、呼ばれたキーを記録する偽のバインディング（`WRITE_RATE_LIMITER`・`AUTH_RATE_LIMITER`）を env に足して渡します。
- テストの設定は `apps/api/vitest.config.ts` にあります。`apps/web/wrangler.jsonc` の `compatibility_date` などを変えたときは、こちらも合わせます。

### 画面のテストの書き方

- [React Testing Library](https://testing-library.com/docs/react-testing-library/intro/) で画面を組み立て、ボタンの名前やラベルなど、利用者に見えるもので要素を探します（`screen.getByRole("button", { name: "投稿" })` など）。
- 入力やクリックは `@testing-library/user-event` で行います。
- `useNavigate` などを使うページは、`<MemoryRouter>` で囲んで表示します。
- 本物の API には届かないので、API を呼ぶ処理を試すときは `fetch` を `vi.spyOn` で差し替えます。ログインが必要なページは、`apps/web/test/fake-api.tsx` の `mockApi`（「GET /api/ranking」のようにパスごとに応答を決める）と `renderApp`（ログイン済みの状態でアプリ全体を指定の URL から表示する）を使うと手早く書けます。ログイン状態の確認（`GET /api/auth/me`）と、ヘッダーのベルが読む未読の件数（`GET /api/notifications/unread-count`）は、用意しなければそれぞれログイン中・0 件として答えます。
- 同じ API が何度も呼ばれ、呼ばれるたびに違う応答を返したいとき（操作のあとに詳細を読み直すなど）は、`apps/web/test/tasks.ts` の `mockApiInOrder` を使います。タスクの応答の見本（`memberTask`・`myProgress`）もここにあります。
- 見た目（色やクラス）はテストしません。設定は `apps/web/vitest.config.ts` にあります。

## フォルダ構成

```
apps/web/         画面（React + Vite + Tailwind CSS）。Worker の設定（wrangler.jsonc）もここ
  src/pages/        ページ
  src/components/   ボタンなどの部品
  public/_headers   画面と静的ファイルに付けるセキュリティヘッダー（CSP など）
apps/api/         API（Hono）と DB の定義（Drizzle）
packages/shared/  画面と API で共有する型・zod スキーマ・定数
firmware/         BLE デバイスのファームウェア（中身はこれから）
scripts/          セットアップ用のスクリプト
```

画面と API は別のフォルダですが、動かすときは 1 つの Cloudflare Worker になります。
`/api/` で始まる URL は API が処理し、それ以外は画面を返します。

## DB の中身を見る

`pnpm dev` を動かしたまま、<http://localhost:5173/cdn-cgi/local/explorer> を開くと、ローカルの DB を表で見たり編集したりできます（Cloudflare の Local Explorer という画面です）。

1. 左のメニューの「D1 Databases」の下にある「DB」を押す
2. 画面の上のほうにある「Select table」を押し、見たいテーブルを選ぶと、中身が表で表示される
3. データが増えたはずなのに見えないときは、「Select table」の右にある更新ボタン（丸い矢印）を押す

「Query」の入力欄に SQL を書いて「Run」を押す方法もあります。

```sql
SELECT * FROM users;
```

いまあるテーブルは次のとおりです。

| テーブル        | 中身                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `users`         | ログインしたことのある人。ログインに成功すると 1 行増える                                                               |
| `sessions`      | ログイン中のセッション。ログインで 1 行増え、ログアウトで消える（全端末からのログアウトでは、その人の行がすべて消える） |
| `tasks`         | 作成されたタスクとその詳細。`type` は種類（`growth` 成長 / `contribution` 貢献 / `real` リアル）                        |
| `progress`      | タスクへの参加の記録。参加で 1 行増え、辞退・非承認のあとも残る                                                         |
| `point_entries` | ポイントの台帳。承認で 1 行増え、承認を取り消すとマイナスの行が 1 行増える。行は消さない                                |
| `d1_migrations` | 適用済みのマイグレーションの記録。自動で作られるので触らない                                                            |

`users` の主な列:

| 列                | 中身                                                                |
| ----------------- | ------------------------------------------------------------------- |
| `github_id`       | GitHub が割り振る数値の ID。本人の照合に使う。変わらない            |
| `github_username` | GitHub のユーザー名（`github.com/◯◯` の部分）。本人が変更できる     |
| `name`            | GitHub のプロフィールの表示名（Name 欄）。設定していない人は `NULL` |
| `is_admin`        | 運営なら `1`、メンバーなら `0`                                      |
| `disabled_at`     | 運営が無効にした日時。有効な人は `NULL`                             |

`github_username`・`name`・`avatar_url` は、ログインのたびに GitHub の最新の値で上書きされます。
`is_admin` を書き換えると、次の操作からすぐ権限が変わります（運営の画面を手元で試したいときに使えます）。

`tasks` の `closes_at`（締め切り）は `NULL`（無期限）か、ミリ秒付きの UTC（`2027-01-01T00:00:00.000Z` の形）だけを入れられます（CHECK `tasks_closes_at_format`）。締め切りの判定は文字列の大小で比べるので、ほかの形（ミリ秒なし・`+09:00` など）や、文字列でない値（BLOB）、NUL を含む文字列は DB が断ります。手で書き換えるときもこの形にしてください。

画面に出る `00000000-0000-...` は、ローカル用の仮のデータベース ID です。異常ではありません。

ローカルの DB は `apps/web/.wrangler/` にファイルとして保存されます。最初からやり直したいときは、このフォルダを消して `pnpm bootstrap` を実行してください。

## テーブルを変えるとき

1. `apps/api/src/db/schema.ts` を編集する
2. `pnpm db:generate` を実行する（`apps/api/drizzle/` に SQL と `meta/` の更新ができる）
3. `pnpm db:migrate:local` を実行して、ローカルの DB に反映する（`pnpm dev` を起動し直しても反映される）
4. 画面や API で動きを確かめる
5. `schema.ts` の変更と、`apps/api/drizzle/` 以下の変更（SQL と `meta/` の両方）をまとめてコミットする

CHECK を足すなど、SQLite で表を作り直す変更は、生成された SQL のままでは D1 で流れないことがあります（D1 では `PRAGMA foreign_keys=OFF` が効かず、`progress` → `tasks`、`point_entries` → `progress` の外部キーで失敗する）。そのときは `apps/api/drizzle/0004_point_entries.sql`・`0007_tasks_closes_at_check.sql` のように SQL を手で直して理由をコメントに書き、`apps/api/test/migration-0007.test.ts` のように行の入った DB に流すテストを足します。D1 は GLOB・LIKE のパターンを 50 バイトまでに制限している点にも気をつけてください。

`meta/` は次のマイグレーションを作るときの基準になります。SQL だけをコミットすると、他の人の環境で番号や内容がずれます。

マイグレーションのファイルは 2 人が同時に作ると衝突しやすいので、DB の変更は API 担当に集めます。

### 0007 が `tasks_closes_at_format` で止まったとき

0007（`0007_tasks_closes_at_check.sql`）は、形の違う `closes_at` の行が 1 つでもあると失敗し、何も変えずに止まります（値を勝手に直さないため）。次の SELECT で行を探し、`closes_at` を正しい形（`2027-01-01T00:00:00.000Z` のようなミリ秒付きの UTC）か `NULL` に直してから、マイグレーションを流し直してください。

```sql
SELECT id, title, closes_at FROM tasks
WHERE closes_at IS NOT NULL
  AND NOT (typeof(closes_at) = 'text'
    AND length(CAST(closes_at AS BLOB)) = 24
    AND substr(closes_at, 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'
    AND substr(closes_at, 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]'
    AND substr(closes_at, 20) GLOB '.[0-9][0-9][0-9]Z');
```

ローカルなら `pnpm exec wrangler d1 execute momopo-db --local --command "…"`（`apps/web` で実行）で流せます。

## 秘密情報の扱い

このリポジトリは公開されています。次のものは絶対にコミットしないでください。

- `apps/web/.dev.vars`（GitHub ログイン用の Client Secret、Discord の Webhook の URL など）
- デバイスの API キー

値は `.dev.vars` にだけ書きます。`.dev.vars` は `.gitignore` で除外してあり、リポジトリには値の入っていない `.dev.vars.example` だけを置いています。

`pnpm build` でできる `apps/web/dist/` にも `.dev.vars` の中身がコピーされます。`dist` フォルダをそのまま人に渡したり、どこかにアップロードしたりしないでください（Git からは除外してあります）。

## 本番に出すとき

本番へのデプロイはまだ準備していません。出す前に、少なくとも次が必要です。

- Cloudflare に本番用の D1 を作り、`apps/web/wrangler.jsonc` の `database_id` をその ID に置き換える
- 本番の D1 にマイグレーションを適用する（ローカル用の `pnpm db:migrate:local` では本番には反映されない）
- 行の入った本番の D1（`--remote`）に、表を作り直すマイグレーション（0004・0007 など）を初めて当てる前は、`wrangler d1 export` で控えを取り、その写しの DB で試してから当てる。リモートへの適用の経路（SQL の全文を 1 回で送る）で、途中で失敗したときに全体が取り消されるかは未検証（テストで確かめたのは、テスト用の仕組みが 1 回の batch で流す場合だけ）
- 本番用の OAuth App を作り、`GITHUB_CLIENT_ID`・`GITHUB_CLIENT_SECRET`・`ADMIN_GITHUB_IDS` を Cloudflare に登録する
- `apps/web/wrangler.jsonc` の `ratelimits` の `namespace_id` が、本番のアカウントのほかの Worker の値と重なっていないか確かめる（「レート制限」）
- Discord 通知を使うなら、`DISCORD_MEMBER_WEBHOOK_URL`・`DISCORD_ADMIN_WEBHOOK_URL` を `wrangler secret put` で登録する（「Discord 通知の設定」）
- 独自ドメインで出すなら、Cloudflare の Always Use HTTPS を有効にする（http で届いたリクエストでは、セッションの Cookie が `__Host-` の名前にならず、その保護が効かないため）。ドメインが決まったら HSTS も付ける（`apps/api/src/index.ts` と `apps/web/public/_headers`）

## 名前を変えるとき

名前が書いてある場所は次のとおりです。

| 変えたいもの         | 場所                                                                             | 影響                                    |
| -------------------- | -------------------------------------------------------------------------------- | --------------------------------------- |
| 画面に出るアプリ名   | `packages/shared/src/index.ts` の `APP_NAME`、`apps/web/index.html` の `<title>` | なし                                    |
| Worker の名前        | `apps/web/wrangler.jsonc` の `name`                                              | `*.workers.dev` の URL が変わる         |
| DB の名前            | `apps/web/wrangler.jsonc` の `database_name`                                     | Cloudflare 側の DB と合わせる必要がある |
| ルートのパッケージ名 | `package.json` の `name`                                                         | なし                                    |

パッケージ名（`@app/web` など）とコード内の `env.DB` には、アプリ名を入れていません。

## 困ったとき

**「Node.js のバージョンが古いです」と出る**
Node.js を 22.22 以上にしてください。`node -v` では新しいのにこのエラーが出る場合は、pnpm が別の古い Node で動いています。Volta で pnpm を入れていると、pnpm は入れたときの Node で動き続けます。Node を新しくしたあとに `volta install pnpm` で入れ直すと直ります。

**Windows で「このシステムではスクリプトの実行が無効になっている」と出る**
PowerShell の設定で pnpm の起動が止められている可能性があります（まだ Windows で確かめられていないので、出たら教えてください）。

**「Port 5173 is already in use」と出る**
別のターミナルで `pnpm dev` が動いたままです。そちらを Ctrl + C で止めてください。GitHub ログインのコールバック URL と合わせるため、ポートは 5173 に固定しています。
