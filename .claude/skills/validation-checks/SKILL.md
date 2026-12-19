---
name: validation-checks
description: "入力の決まり（型・必須・長さ・範囲・日時・enum・Unicode・状態遷移・エラーの形・境界値）を決める・点検するスキル。packages/shared の zod 4 スキーマを API と画面で共有し、DB の CHECK とそろえる書き方と、チェックリストをまとめている。「入力チェックを足して」「バリデーションを書いて」「スキーマを追加」「項目を増やして」「この入力で大丈夫か見て」「バリデーションをレビューして」「境界値のテストを書いて」と頼まれたときや、packages/shared/src/index.ts のスキーマを足す・変えるときは、小さな項目追加でも必ずこのスキルを読むこと。ルートへのつなぎ方は hono-patterns、フォームの組み立ては react-patterns、権限や表示の安全面は security-checks を使う。"
---

# validation-checks

入力（API の本文・クエリ・URL パラメータ、画面のフォーム、環境変数、外部サービスから来る値）を足す・変える・レビューするときに確かめることの一覧。
一般的な観点と、このリポジトリでの具体的なやり方の両方を書く。

ルートに validator をつなぐ方法や、エラー応答の組み立て方は **hono-patterns** スキルにある。このスキルは「何を確かめるか」を扱う。
検証が信頼の境界の内側で行われているか（権限、表示での無害化など）は **security-checks** スキルが見る。

## 基本の考え方

1. **サーバーで必ず確かめる。** 画面の検証は使いやすさのためで、守りにはならない。API は画面を通らずにも呼べる。
2. **スキーマは 1 つにする。** `packages/shared/src/index.ts` に zod で書き、API（`hono/validator` 経由）と画面（`safeParse`）の両方で同じものを使う。見本は `createTaskSchema`: API は `json-input.ts` の `jsonInput(createTaskSchema)`、画面は `AdminTaskNewPage.tsx` の `createTaskSchema.safeParse(toInput(values))`。別々に書くと、片方だけ直して食い違う。
3. **DB の CHECK と値をそろえる。** `apps/api/src/db/schema.ts` の CHECK（`tasks_title_length` の 1〜50 など）とスキーマの上限・下限を同じにする。値の一覧は shared の定数（`TASK_STATUSES` など）から CHECK も作る。CHECK は最後の砦で、利用者へのエラーはその前に項目ごとの 400 で返す。
4. **受け取る項目を決める。** 入力のスキーマは `z.strictObject` にし、知らない項目は断る。ID・作成者・日時のようにサーバーが決める項目を受け取らない。
5. **断るときは、どの項目をどう直せばよいかを日本語で返す。** `{ ok: false, error: "invalid_input", issues }` の `issues[].path` で画面が項目の下にエラーを出す。メッセージは zod の第 2 引数（または `error`）で日本語にする。

zod は 4 の書き方にそろえる: `z.strictObject(...)`、`z.iso.datetime({ precision: 3, error: "…" })`、`z.enum(VALUES, "…")`、メッセージは第 2 引数。`.strict()`、`z.string().datetime()`、`required_error` は使わない。`packages/shared/src/index.ts` の先頭の `z.config({ jitless: true })` は消さない（画面の CSP が eval を許していないため。security-checks の「セキュリティヘッダー」）。

## チェックリスト

新しい入力を足すとき・レビューするときに上から見る。当てはまらない項目は飛ばしてよいが、「なぜ当てはまらないか」を言えるようにする。

### 受け取り方

- [ ] JSON の本文を受け取るルートが、Content-Type が JSON でない本文を 415 で断っているか（`jsonInput` の形。理由と付け方は hono-patterns の 4 節）。
- [ ] 本文を読むルートに `jsonBodyLimit`（64KB、413）が validator より前に付いているか（hono-patterns の 4 節）。文字数の上限だけでは、検証の前に巨大な本文を読み込んでしまう。
- [ ] 本文が要らない操作（判定依頼・辞退など）で、本文を受け取っていないか。
- [ ] 壊れた JSON は 400 `invalid_json` になるか（`index.ts` の `onError` が扱う）。

### オブジェクトの形

- [ ] `z.strictObject` か（`taskFieldsSchema` が見本）。`z.object` だと知らない項目を黙って落とすので、打ち間違いや「送ったのに効かない」に気づけない。
- [ ] `id`・`createdBy`・`createdAt`・`updatedAt`・`userId` など、サーバーが決める項目を受け取っていないか。操作した人は `c.var.user` から入れる。
- [ ] 作成後に変えられない項目（タスクの `type` など）を、編集のスキーマから外しているか（`updateTaskSchema` は `type` を含まず、送られたら断る）。
- [ ] 編集が「全項目必須（置き換え）」か「送った項目だけ（部分更新）」かを決め、スキーマと画面と docs/development.md がそろっているか。
- [ ] 項目どうしの決まり（成長タスクは定員・締め切りなし、など）は、作成なら `superRefine`、保存済みの値に依存するなら API で確かめているか（`growthLimitIssues` を作成と編集の両方で使っている）。`refine` を付けたスキーマには `omit`・`pick` が使えないので、土台のスキーマを分けておく。配列の `.max()` などの失敗はそこで検証を打ち切り、`superRefine` の項目どうしの検査が動かなくなるので、一緒に使うときは件数も `superRefine` の中で数える。

### 文字列

タスクのタイトル・説明は、`packages/shared/src/index.ts` の `taskText`（そのファイルの中だけの関数）が下の項目をすべて確かめている。整える順は（説明だけ）改行を `\n` にそろえる → `trim()` → NFC で、そのあと 1 つの `superRefine`（`taskTextProblem`）で 単独サロゲート → 改行（タイトルだけ）→ 使えない文字 → 見えない文字だけ → コードポイントの文字数 の順に見て、最初の 1 つだけをエラーにする。同じファイルに文字列の項目を足すときは `taskText` を使い、別の決まりが要るときだけ新しく書く。export されている部品は `isInvisibleOnly`（見えない文字だけか）と `taskTextLength`（整えてから数えた文字数）。

- [ ] `.trim()` を、長さの検証より**前**に置いているか。空白だけの値を「入力あり」にしないため。
- [ ] `trim()` では消えない「見えない文字だけ」の値（`U+200B` など）を断っているか（`isInvisibleOnly`）。全角スペース（`U+3000`）は `trim()` で消える。
- [ ] 最大長があるか。DB の CHECK（`length()`）と同じ数か。
- [ ] 改行を許す項目か。1 行の項目（タイトル・名前）は改行とタブも断る。複数行の項目（説明）は `\n` と `\t` だけ許す。
- [ ] 制御文字（`U+0000`〜`U+001F`、`U+007F`〜`U+009F`）を断っているか。`\u0000` だけを断っていて、ほかの制御文字が通っていないかも確かめる。
- [ ] 双方向制御文字（`U+202A`〜`U+202E`、`U+2066`〜`U+2069`、`U+200E`、`U+200F`、`U+061C`）を断っているか。表示の向きを変えて、ほかの部分を偽って見せられる。
- [ ] 単独サロゲート（`"\ud800"`）を断っているか。JSON では書けてしまい、D1 に入ると U+FFFD に化けて、編集でも元に戻せなくなる。
- [ ] NFC に正規化するか（`.normalize("NFC")`）。同じ見た目の文字列が別の値として保存され、長さも変わる。ただし NFC は互換漢字（U+FA19 の「神」など）を標準の字に変えるので、人名のように字形を変えてはいけない項目では考え直す。
- [ ] 「1 文字」を何で数えるか決めているか。zod 4 の `.max()` と SQLite の `length()` はコードポイントで数える（同じ）。結合文字や ZWJ の絵文字は見た目より多く数える。画面の文字数の表示も同じ数え方にする（`taskTextLength`）。
- [ ] 1 つの項目にエラーが 2 件重ならないか。`refine` を並べると 1 つの値に複数のエラーが出て、`abort` で止めるとオブジェクトの `superRefine`（成長タスクの定員・締め切り）まで止まる。`taskText` が確かめる場所を 1 つにまとめているのはこのため。

具体的な正規表現と zod の書き方は **`references/unicode-text.md`** にある。文字列の項目を足す・直すときは読むこと。

### 数値

- [ ] `.int()` が要る値（ポイント・人数）に付いているか。`1.5` を通さない。
- [ ] 最小・最大があるか。DB の CHECK と同じか（`rewardPoints` 1〜10000、`capacity` 1〜500）。
- [ ] 文字列から数値にする所（フォームの入力、クエリ、環境変数）で、`Number("")` が 0、`Number("1e3")` が 1000、`Number(" 12 ")` が 12 になることを考えているか。`z.coerce.number()` も同じ動きをする。フォームは `AdminTaskNewPage.tsx` の `toInteger`（空欄は `undefined`、全角数字は半角にし、`isIntegerText` で数字だけの文字列のときだけ数値、それ以外は `NaN` にしてスキーマのエラーにする）が手本。クエリや環境変数は `/^\d+$/` で確かめてから数値にする（下の「環境変数と外部から来る値」）。
- [ ] `null` を「なし」の意味で受け取るなら `.nullable()` で明示しているか（定員なし = `null`）。

### 日時

- [ ] 形式を 1 つに決めているか。このリポジトリは UTC・ミリ秒付きの ISO 8601（`2026-12-31T09:00:00.000Z`）で、`z.iso.datetime({ precision: 3 })`。形式が 1 つなので、DB でも API でも文字列のまま大小を比べられる（`closedReasonsOf`、週の境界）。
- [ ] 実在しない日付（`2026-02-30`）を断っているか。`z.iso.datetime` は断る。自前の正規表現で受けるときは、`Date` に直して同じ文字列に戻るかで確かめる（`pointCursorSchema` が見本）。
- [ ] 過去の日時や、ありえない年（`0000-01-01T00:00:00.000Z` は形式としては通る）を断るか決めたか。タスクの締め切りは決まっている: 作成は「いま」より後だけ（`closesAtPastIssues(input, now)` を作成 API と作成画面の両方で呼ぶ）、編集で過去にするのは「その場で締め切る」操作として許す、年は 2000〜9999（スキーマの `refine`）。ほかの日時の項目を足すときは、過去を許すかを仕様として相談する。
- [ ] 開始と終了のような前後関係を確かめているか。
- [ ] 文字列のまま大小を比べる日時の列（`closes_at` など）は、DB にも形式の CHECK があるか確かめる。無いと、検証をすり抜けた別の形の値で比較の結果が狂う。
- [ ] 「いま」はスキーマの外から渡しているか（`closesAtPastIssues` の形）。スキーマの中で `Date.now()` を呼ぶと、画面と API で判定がずれ、テストで時刻を固定しにくい。
- [ ] 画面の `<input type="datetime-local">` の値（タイムゾーンなし）を、端末に左右されずに UTC に直しているか（`jstToUtcIso` は `+09:00` を付けて直す）。`min` を付けて過去を選びにくくしているか。

### 決まった値（enum）

- [ ] 値の一覧を `packages/shared` の定数（`TASK_TYPES`、`PROGRESS_STATUSES` など）に置き、スキーマ・DB の CHECK・画面のラベルで同じ定数を使っているか。
- [ ] 作成で選べる値を絞る必要があるか（`CREATABLE_TASK_TYPES` は `real` を除く）。
- [ ] 画面で値を表示に変えるとき、知らない値を `Object.hasOwn` で確かめてから引いているか（`LoginPage.tsx` の `loginErrorMessage`）。知らない値は、受け取った文字列をそのまま出さず、決まった文にする（理由は security-checks の「XSS と表示」）。

### ID と URL パラメータ

- [ ] URL の ID を、DB を引く前に形で確かめるか決めたか。既存の API は形を見ずに引き、なければ 404 `not_found` にしている。形で断るなら、400 か 404 かをほかの API とそろえる。ID はサーバーが `crypto.randomUUID()` で作る。
- [ ] 画面から呼ぶとき、URL から来た ID を `apps/web/src/ids.ts` の `isId`（英数字・`_`・`-` の 1〜64 文字）で確かめてから hc の `param` に渡しているか。合わなければ API を呼ばずに「見つかりません」にする（`encodeURIComponent` では `..` が残る。決まりは hono-patterns の「hc の `param` に渡す値」）。
- [ ] カーソルのような不透明な値も、形を確かめているか（`pointCursorSchema` は日時と ID の形を正規表現で確かめ、実在する日時かも見る）。

### 一覧とページング

- [ ] 1 回で返す件数に上限があるか（`POINT_PAGE_SIZE`、`ADMIN_RECENT_GRANTS_LIMIT`、ページ分けをしない一覧の `LIST_LIMIT`）。上限のない一覧を足すときは、件数が増えたときの扱いを相談する。
- [ ] 件数を利用者が指定できるなら、最大値で抑えているか。
- [ ] 続きは OFFSET ではなくカーソルで取っているか（hono-patterns の `references/d1-drizzle.md`）。

### 状態と権限

- [ ] 状態遷移の表（issue #28 の 3 節、docs/development.md の「タスクの参加の流れ」）にない遷移を受け付けていないか。
- [ ] 「いまの状態なら変える」という条件付きの書き込みにし、1 行も変わらなければ 409 を返しているか。入力の形の誤り（400）と混ぜない。
- [ ] 本人・運営・運営自身の分などの条件を、書き込みの WHERE に入れているか。
- [ ] ほかの人向けの応答に、返してはいけない項目が入っていないか（`publicUserSchema` を使う）。

### エラーの形

- [ ] `{ ok: false, error: "snake_case", ...補足 }` の形か。入力の誤りは `invalid_input` + `issues`。
- [ ] `issues[].path` が画面の入力欄の名前と一致するか。画面は `toFieldErrors` で項目ごとに最初の 1 つを出す。
- [ ] メッセージが日本語で、何をすればよいかが分かるか（「タイトルは50文字以内にしてください」）。オブジェクト全体の型違いや知らない項目のエラーは zod の英語のままになるので、`z.strictObject(shape, "…")` で根っこのメッセージも日本語にするか、画面で決まった文に置き換える。

### 環境変数と外部から来る値

- [ ] 環境変数を厳密に読んでいるか。`Number()` は `"1e3"` を 1000、`"0x10"` を 16、`"1.0"` を 1 にするので、そのまま使わない。数値の一覧は前後の空白を取ったうえで `/^\d+$/` に合うものだけを採り、`Number.isSafeInteger` で桁あふれを、`> 0` で 0 を除く（`auth/routes.ts` の `adminIds` が手本。`ADMIN_GITHUB_IDS` を読む）。URL は形を確かめる（`isDiscordWebhookUrl`）。未設定と空文字（`.dev.vars` の `KEY=`）を同じに扱う（`postToDiscord` は `trim()` して空なら送らない）。
- [ ] 外部サービス（GitHub のプロフィールなど）から来る値も、利用者の入力と同じように扱っているか。表示名は空や空白だけ、ゼロ幅スペースだけ、双方向制御文字を含むことがある。画面は `apps/web/src/format.ts` の `displayName(user)` を通す（向きの制御文字を取り除き、`trim()` し、`isInvisibleOnly` なら `githubUsername` にする）。API の Discord 通知は `discord/notify.ts` の別の `displayName(name, githubUsername)` で、`trim()` だけで確かめる（向きの制御文字は `sanitizeForDiscord` が消す）。
- [ ] 秘密の値をエラーメッセージやログに出していないか。

### 画面のフォーム

フォームの組み立て方（状態の持ち方、二重送信の防止、401 の扱い）は **react-patterns** スキル、エラーの見せ方とフォーカスは **ux-checks**・**a11y-checks** スキルにある。ここでは値の扱いだけを見る。

- [ ] 送る前に shared のスキーマで `safeParse` し、API の 400 の `issues` も同じ関数で項目の下に出しているか（`AdminTaskNewPage.tsx` が見本）。
- [ ] `<input>` の値はすべて文字列。空欄を `undefined` にしてから数値・日時に直しているか。
- [ ] HTML の `maxLength` は UTF-16 の単位で数えるので、zod（コードポイント）とずれる。上限はスキーマで確かめ、「残り◯文字」は保存するときと同じく整えてから数える（`components/RemainingCount.tsx` の `RemainingCount` が `taskTextLength` を使う）。
- [ ] 整数の欄は `type="text"` + `inputMode="numeric"` にしているか（`type="number"` はホイールで値が変わり、`1e3` も受ける）。値は上の `toInteger` で直す。
- [ ] 「いま」で決まる決まり（締め切りは未来だけ）を、送る前にも API と同じ関数（`closesAtPastIssues`）で確かめているか。日時の欄の `min` も合わせる。
- [ ] 隠した入力欄の値を送っていないか（成長タスクでは定員・締め切りを `null` で送る）。

## このリポジトリで実際にあった落とし穴

直ったものも、同じ形が別の項目に出やすいので残している。書くときとレビューのときに確かめる。

- 締め切りに過去の日時や `0000` 年を指定できた。日時の項目は、形式だけでなく範囲（年の下限、過去を許すか）も確かめているか見る。
- 単独サロゲートがタイトル・説明を通り、DB で U+FFFD に化けて編集でも直せなくなった。新しい文字列の項目でも単独サロゲートを断っているか確かめる。
- タイトル・説明に制御文字、双方向制御文字、見えない文字だけの値、（タイトルに）改行が入った。`\u0000` だけを断っていないか、`taskText` と同じ範囲を確かめているかを見る。
- GitHub の表示名を整えずに保存し、画面が `name ?? githubUsername` で表示したため、空文字の名前が空欄になった。`??` は空文字を拾わない。名前を出す所が `format.ts` の `displayName` を通っているか確かめる。
- 数値の欄で `1e3` が 1000 として通り、空のまま送ると「数値で入力してください」と出た。整数の欄が `toInteger` の形で、空なら「入力してください」になるか確かめる。
- 環境変数の ID を `Number()` で読み、`"1e3"` が 1000 になった。環境変数の数値が `adminIds` の読み方になっているか確かめる（上の「環境変数と外部から来る値」）。
- 検証エラーの形が API ごとに違い、根っこのエラーが zod の英語だった。新しい API は既存の形（`invalid_input` + `issues`）に合わせる。
- URL から取った値を、形を確かめずに hc の `param` にそのまま渡していた。`isId` を通しているか確かめる。
- Content-Type のない本文の 415、作成の応答の `.returning()`、本文の上限は hono-patterns の「実際にあった落とし穴」、`login_error` の表示は security-checks の「実際にあった落とし穴」にある。

## 境界値のテスト

スキーマの境界は `packages/shared/src/index.test.ts`（Node で速く動く）で細かく書き、API のテスト（`apps/api/test`）では代表を 1 つと、エラーの形・ステータスを確かめる。
書き方と例は **`references/boundary-tests.md`** にある。スキーマを足した・変えたときは読んで、上限ちょうど・1 つ超え・下限・空・型違い・知らない項目のテストを足すこと。

実行: `pnpm --filter @app/shared test`、`pnpm --filter @app/api test`、`pnpm typecheck`。
