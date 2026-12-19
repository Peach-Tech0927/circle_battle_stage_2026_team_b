# ローカルの D1 にテストデータを入れる

探索的テストで、権限の違う人やいろいろな状態のタスクを用意する手順。コマンドは、とくに書いていなければ、**開発サーバーを起動したチェックアウトの** `apps/web` で実行する（`wrangler.jsonc` があるフォルダ）。ローカルの D1 はチェックアウト（worktree）ごとに別なので、別の場所で実行すると、入れたデータがサーバーから見えない。開発サーバー（`pnpm dev`）は動かしたままでよい。

**どのコマンドにも `--remote` を付けない。** 付けると本番の D1 に書き込む。

## 目次

1. ログイン済みのユーザーを作る
2. ブラウザでその人になる
3. タスクを作る（API から）
4. 参加・判定依頼・承認の状態を作る
5. 締め切りを過ぎた状態を作る
6. 中身を見る
7. 片付ける

## 1. ログイン済みのユーザーを作る

本物のログインと同じ形で、`users` と `sessions` に行を入れる。Cookie には生のトークン、`sessions.id` にはその SHA-256 の 16 進、`expires_at` は UNIX 秒（`apps/api/src/auth/session.ts`、`apps/api/test/helpers.ts` の `login()` と同じ）。

スキルに同梱の `scripts/make-login.mjs` が SQL を作る。GitHub の数値 ID は一意なので、ほかと重ならない大きな値（900000001 から順に）を使う。出力の SQL ファイルは作業用の一時フォルダ（スクラッチパッドがあればそこ）に置き、リポジトリの中に置かない。

```sh
S=<リポジトリのルート>/.claude/skills/exploratory-testing/scripts/make-login.mjs
T=<一時フォルダ>
node "$S" exp-admin-1  admin  900000001 > "$T/exp-admin-1.sql"
node "$S" exp-member-1 member 900000002 > "$T/exp-member-1.sql"
node "$S" exp-member-2 member 900000003 > "$T/exp-member-2.sql"

for f in "$T"/exp-*.sql; do
  pnpm exec wrangler d1 execute momopo-db --local --file "$f"
done

# Cookie の値（1 行目のコメント）を取り出す
head -1 "$T"/exp-*.sql
```

- 1 行目の `-- Cookie: session=…` の `session=…` の部分が、そのまま Cookie ヘッダーに入れる値になる。
- セッションの期限は 14 日（本物のログインと同じ）。作ってから 1 日以上たつと、使ったときに延長され、Cookie が API から HttpOnly で付け直される。そうなると `document.cookie` では消せも上書きもできなくなるので、そのときは画面右上の「ログアウト」を押す。切れたとき・ログアウトを押してしまったときは、同じ引数でもう一度スクリプトを実行して流す。すでにいるユーザーは作り直さず、新しいセッションだけを足す（1 行目の Cookie の値は新しくなる）。すでにいるユーザーの権限は変わらないので、権限を変えたいときは下の UPDATE を使う。
- 同じ GitHub の ID を別のユーザー名で使うと、セッションは入らない。wrangler の出力で行が変わったかを見て、Cookie が効かないときはまず ID の重なりを疑う。
- 名前や表示名で意地悪な値（絵文字・HTML・双方向の制御文字）を試したいときは、ユーザーを作ったあとに UPDATE する。シェルの引用で崩れないよう、SQL はファイルに書いて `--file` で流す。

```sql
-- char(8238) は U+202E（右から左への上書き）。見えない文字は char() で入れると、ファイルの中で見分けられる
UPDATE users SET name = '<b>太字</b>' || char(8238) || '反転' WHERE github_username = 'exp-member-1';
```

自分の GitHub アカウントの権限を切り替えるだけなら、行を作らずに次で足りる（次のリクエストからすぐ効く）。

```sh
pnpm exec wrangler d1 execute momopo-db --local --command "UPDATE users SET is_admin = 0 WHERE github_username = '<自分のユーザー名>'"
```

## 2. ブラウザでその人になる

**Cookie は利用者のブラウザのプロファイル全体で共有される。** 新しいタブを作っても、利用者がほかのタブで開いている `localhost`（ポートが違っても同じ）と同じ Cookie になる。入れると利用者のタブもテスト用のユーザーになり、消さなければテストのあとも残る。SKILL.md の「別の人としてブラウザで開く」のとおり、先に利用者の了承を得て、終わったら元に戻す。別のプロファイルを使えるなら、そちらを優先する。

1. いまの Cookie が本物の GitHub ログインのもの（HttpOnly）なら、最初の 1 回だけ画面右上の「ログアウト」を押して消す。JavaScript から上書きできないため。利用者の手元のログインが切れ、あとでログインし直してもらうことになるので、了承を得てから押す
2. `mcp__claude-in-chrome__javascript_tool` で `document.cookie = "session=<トークン>; path=/"` を実行する
3. 再読み込みする。ヘッダーに `exp-…` の名前が出れば成功
4. 終わったら `document.cookie = "session=; path=/; max-age=0"` で消し、再読み込みしてログイン画面に戻ることを確かめる。1 でログアウトを押していたら、利用者にログインし直しが要ることを伝える

この Cookie は HttpOnly ではないので、`exp-` のユーザーどうしは 2 と 3 だけで切り替えられる。切り替えのたびに「ログアウト」を押さない。ログアウトは `sessions` の行ごと消すので、そのトークンは curl でも使えなくなる（押したら 1 節のスクリプトを同じ引数でもう一度実行する）。手元のテストなので、HttpOnly でないことは問題にしない。

curl では `-H 'Cookie: session=<トークン>'` を付ける。

```sh
curl -s http://localhost:5173/api/auth/me -H 'Cookie: session=<トークン>'
```

## 3. タスクを作る（API から）

タスクは SQL ではなく、運営として作成 API から作る。入力の検証（`createTaskSchema`）と DB の CHECK を通るので、実際にありうる状態だけができる。

```sh
A='Cookie: session=<運営のトークン>'
# 貢献タスク（定員 1、締め切りあり）
curl -s -X POST http://localhost:5173/api/admin/tasks -H "$A" -H 'Content-Type: application/json' \
  -d '{"title":"exp 定員1","description":"探索的テスト用","rewardPoints":10,"status":"open","capacity":1,"closesAt":"2027-01-31T09:00:00.000Z","type":"contribution"}'
# 成長タスク（定員・締め切りは null に固定）
curl -s -X POST http://localhost:5173/api/admin/tasks -H "$A" -H 'Content-Type: application/json' \
  -d '{"title":"exp 成長","description":"探索的テスト用","rewardPoints":5,"status":"open","capacity":null,"closesAt":null,"type":"growth"}'
```

- 応答（201）の `id` がタスクの ID。
- `closesAt` はミリ秒付きの UTC（`…T09:00:00.000Z`）。`status` は `open` か `closed`。
- 画面から作る（`/admin/tasks/new`）のも、それ自体がテストになる。
- 境界値の入力（50 文字・51 文字のタイトル、3000 文字の説明、ポイント 10000・10001、定員 500・501）は、node で本文を作って送ると数え間違いがない。

```sh
node -e 'console.log(JSON.stringify({title:"あ".repeat(51),description:"x",rewardPoints:1,status:"open",capacity:null,closesAt:null,type:"growth"}))' \
  | curl -s -i -X POST http://localhost:5173/api/admin/tasks -H "$A" -H 'Content-Type: application/json' --data-binary @-
```

## 4. 参加・判定依頼・承認の状態を作る

メンバーと運営の API を順に呼ぶ。台帳（`point_entries`）や `progress` に SQL で直接入れない。行の決まり（付与と取り消しの組、`dedupe_key`）を崩しやすく、実際には起きない状態になる。

```sh
M='Cookie: session=<メンバーのトークン>'
curl -s -X POST   http://localhost:5173/api/tasks/<taskId>/participation            -H "$M"  # 参加
curl -s -X POST   http://localhost:5173/api/tasks/<taskId>/participation/submission -H "$M"  # 判定をお願いする
curl -s           http://localhost:5173/api/admin/submissions                       -H "$A"  # progressId を調べる
curl -s -X POST   http://localhost:5173/api/admin/progress/<progressId>/approve     -H "$A"  # 承認
curl -s           http://localhost:5173/api/admin/recent-grants                     -H "$A"  # entryId を調べる
curl -s -X POST   http://localhost:5173/api/admin/point-entries/<entryId>/reverse   -H "$A"  # 承認の取り消し
curl -s -X DELETE http://localhost:5173/api/tasks/<taskId>/participation            -H "$M"  # 辞退
```

判定依頼と承認は、`.dev.vars` に Webhook の URL があると本物の Discord のチャンネルに投稿される。SKILL.md の「Discord に投稿されないことを確かめる」（`scripts/check-discord.mjs`）を先に済ませ、「入っていません」と出たときだけ進める。

ランキングや「もっと見る」（30 件ずつ）を試すために多くの獲得が要るときは、タスクとメンバーを増やして上の流れをループで回す。

## 5. 締め切りを過ぎた状態を作る

締め切りを待てないので、ここだけは SQL で `closes_at` を過去にする（貢献タスクだけ。成長タスクは CHECK で締め切りを持てない）。

```sh
pnpm exec wrangler d1 execute momopo-db --local --command "UPDATE tasks SET closes_at = '2026-01-01T00:00:00.000Z' WHERE title = 'exp 定員1'"
```

締め切りの「ちょうど前後」を試すなら、作成 API で 1〜2 分後の `closesAt` を付けて作り、その時刻をまたいで操作する。

## 6. 中身を見る

- 表で見る: http://localhost:5173/cdn-cgi/local/explorer（docs/development.md の「DB の中身を見る」）
- SQL で見る:

```sh
pnpm exec wrangler d1 execute momopo-db --local --command "SELECT github_username, is_admin FROM users WHERE github_username LIKE 'exp-%'"
pnpm exec wrangler d1 execute momopo-db --local --command "SELECT status, released_reason, updated_at FROM progress ORDER BY updated_at DESC LIMIT 10"
pnpm exec wrangler d1 execute momopo-db --local --command "SELECT points, reason, task_title, created_at FROM point_entries ORDER BY created_at DESC LIMIT 10"
```

## 7. 片付ける

- ブラウザに入れたテスト用の Cookie を消す（2 節の 4）。
- セッションは消してよい（ログアウトでも消える）。

```sh
pnpm exec wrangler d1 execute momopo-db --local --command "DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE github_username LIKE 'exp-%')"
```

- 参加や台帳の記録がないテスト用ユーザーは消せる。記録があるユーザー・タスクは外部キー（restrict）で消せない。台帳は消さない決まりなので、無理に消さず、残したことを報告に書く。

```sh
pnpm exec wrangler d1 execute momopo-db --local --command "DELETE FROM users WHERE github_username LIKE 'exp-%' AND id NOT IN (SELECT user_id FROM progress) AND id NOT IN (SELECT user_id FROM point_entries)"
```

- 全部をやり直したいときは、`apps/web/.wrangler/` を消して `pnpm bootstrap` する。利用者が入れたデータも消えるので、必ず了承を得てから行う。
