---
name: react-patterns
description: "apps/web（React 19 + react-router + Tailwind v4 + index.css の自前のテーマ）の画面・部品・hooks を実装するときの主担当のスキル。既存の道具（useLoad・usePagedList・LoadError・format.ts など）の使い方と、読み込み・操作・フォーム・画面のテストの書き方をまとめている。「ページを足して」「画面を作って」「コンポーネントを作って」「API から読み込んで表示して」「フォームを作って」「ボタンで API を呼んで」「この画面のテストを書いて」と頼まれたときや、apps/web/src の .tsx・.ts を書く・直すときは、先に必ずこのスキルを読むこと。API 側の実装は hono-patterns、書き終えた画面の点検は ux-checks・a11y-checks を使う。"
---

# React の書き方（apps/web）

このスキルは「どう実装するか」を扱う。画面の使い勝手の点検は `ux-checks`、アクセシビリティの点検は `a11y-checks` に任せる。実装しながら両方の観点も意識し、書き終えたら必要に応じてそちらも使う。API 側の書き方は `hono-patterns`、スキーマに入れる入力の決まりは `validation-checks`、権限や URL・入力の表示の安全面は `security-checks` にある。

## 着手前に、既存のものを探す

このリポジトリには、読み込み・エラー・表記・見た目の道具がすでに揃っている。新しく作る前に必ず探し、あれば使う。似たものを作ると、表記や 401 の扱いが画面ごとにずれていく（実際に運営画面で起きた）。

| 用途                                                       | 使うもの                                                                                      | 場所                                                                    |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 画面を開いたときの読み込み                                 | `useLoad`                                                                                     | `apps/web/src/useLoad.ts`                                               |
| 「もっと見る」で続きを足す一覧                             | `usePagedList` と `LoadMore`                                                                  | `apps/web/src/usePagedList.ts`、`apps/web/src/components/LoadState.tsx` |
| 読み込み中・失敗・401 の表示                               | `Loading`、`LoadError`（`reason="unauthorized"` で再ログインの案内になる）、`SessionExpired`  | `apps/web/src/components/LoadState.tsx`                                 |
| API の失敗を例外にする                                     | `responseError`、`failureOf`、`UnauthorizedError`                                             | `apps/web/src/api.ts`                                                   |
| URL から来た ID の形                                       | `isId`                                                                                        | `apps/web/src/ids.ts`                                                   |
| 取り消せない操作の前の確認                                 | `ConfirmAction`                                                                               | `apps/web/src/components/ConfirmAction.tsx`                             |
| ボタンで行った操作の結果（成功・失敗・401）                | `ActionResult`（値の型は `ActionResultValue`）                                                | `apps/web/src/components/ActionResult.tsx`                              |
| 日時・ポイント・順位・名前                                 | `formatDateTime`、`formatPoints`、`formatSignedPoints`、`formatRank`、`displayName`           | `apps/web/src/format.ts`                                                |
| ポイントの表示（見える「10pt」と読み上げの「10ポイント」） | `Points`（`signed` で「+10pt」）。数字と単位を分けて書く箇所の読み上げ用の文は `pointsSpeech` | `apps/web/src/components/Points.tsx`、`apps/web/src/format.ts`          |
| タイトル・説明の文字数（「残り◯文字」）                    | `taskTextLength`、`TASK_TITLE_MAX`、`TASK_DESCRIPTION_MAX`                                    | `packages/shared/src/index.ts`                                          |
| タスクの状態の言葉                                         | `recruitmentLabel`、`myStatusLabel`、`conflictMessage`、`isSubdued` など                      | `apps/web/src/taskDisplay.ts`                                           |
| フォームの入力欄の枠・エラー・送信の結果                   | `Field`、`describedBy`、`toFieldErrors`、`SubmitResult`                                       | `apps/web/src/components/FormField.tsx`、`SubmitResult.tsx`             |
| お知らせの未読の件数・既読にする                           | `useUnreadCount`（`count`・`markRead`・`markAllRead`・`isMarked`）                            | `apps/web/src/unreadCount.tsx`                                          |
| 承認待ちの件数（運営のナビとホーム）                       | `usePendingSubmissions`（`count`・`refresh`）。`useAdminAction` は操作のあとに取り直す        | `apps/web/src/pendingSubmissions.tsx`                                   |
| リンクの右上の件数の丸                                     | `CountBadge`（読み上げないので、件数はリンクの `aria-label` で伝える）                        | `apps/web/src/components/CountBadge.tsx`                                |
| 押すと消えるボタンのあとのフォーカス                       | `focusPageTitle`（いまのページの h1 へ移す）                                                  | `apps/web/src/components/PageTitle.tsx`                                 |
| ボタン・リンク                                             | `Button`、`ButtonLink`、`ButtonAnchor`、`TextLink`、`focusRing`                               | `apps/web/src/components/Button.tsx`、`TextLink.tsx`                    |
| 枠・結果表示・見出し                                       | `Card`、`Notice`、`PageTitle`、`Badge`                                                        | `apps/web/src/components/`                                              |
| ユーザーの表示                                             | `UserLink`（アイコン + ページへのリンク）、`Avatar`                                           | `apps/web/src/components/`                                              |
| ログイン中の人                                             | `useMe`（ログイン必須のページ）、`useAuth`                                                    | `apps/web/src/auth.tsx`                                                 |
| 画面と API で共有する型・zod スキーマ・ラベル              | `createTaskSchema`、`TASK_TYPE_LABELS` など                                                   | `packages/shared/src/index.ts`                                          |

部品が足りないときは、docs/development.md の「見た目の作り方」の色・形の決まりに沿って `apps/web/src/components/` に足す。使えない理由があって既存のものを使わないときは、その理由をユーザーに伝える。

### 手本にしないもの

運営画面では、共通の道具と役割が重なる独自版（日時の `formatJst`、名前の `UserBadge`）を作ったために、メンバー画面と表記や見た目がずれたことがある。いまは運営の画面も `format.ts`・`Points`・`UserLink` を使っている。運営用だからといって、日時・ポイント・名前を出す関数や部品を別に作らない。名前は `me.name ?? me.githubUsername` をその場で書かず、必ず `displayName` を通す（空・見えない文字だけの名前と、向きの制御文字を扱っている）。

同じファイルの `useLatestLoad` は、読み直しのあいだも前の一覧を出したままにする運営画面用の読み込みで、401 も `failureOf` で分けている。運営の一覧で使うのはよいが、メンバー画面の読み込みは `useLoad` を使い、3 つ目の読み込みの仕組みを作らない。

## ページとルート

- ページは `apps/web/src/pages/` に作り、`apps/web/src/App.tsx` の `<Routes>` に足す。ログインが要るページは `RequireUser` の中、運営用は `<Route path="/admin" element={<RequireAdmin />}>` の中に入れる。外に置くと、運営でない人にも表示される。ただし画面の出し分けは見た目の整理で、本当の権限チェックは API 側にある。
- 各ページの先頭に `PageTitle` を 1 つ置く。タブの名前と、移動したときの見出しへのフォーカスをここで扱っている。移動したかどうかは URL のパスで決めるので、読み込み後に見出しの文が変わっても、クエリだけが変わっても、フォーカスは動かない。自分で h1 にフォーカスを移す処理を書かない。
- `react-router` から import する（`react-router-dom` ではない）。移動は `ButtonLink` / `TextLink`、API へのページ遷移（ログイン開始など）だけ `ButtonAnchor`。
- URL の `:taskId` のような値でページの中身が決まるときは、外側の部品で `isId` を確かめ（合わなければ API を呼ばずに「見つかりません」）、`key={taskId}` を付けて中身を作り直す（`TaskDetailPage`、`UserPage`、`AdminParticipantsPage`）。`key` は、前のページの結果・確認・実行中の状態を持ち越さないための一番簡単な方法。

## 状態の置き場所

- **派生値は state にしない**。表示用の文字列や絞り込んだ一覧は、描画のたびに計算する（`TasksPage` は種類ごとに `filter` している）。state と props を `useEffect` で同期させると、一瞬古い値が出たり描画が二重になったりする。
- **共有・戻るで再現したい表示条件は URL のクエリに持つ**。`RankingPage` は期間を `?period=total` に持ち、`useSearchParams` で読んでいる。知らない値は既定値に倒す（`periodFrom`）。タブ・絞り込み・並び順・ページ番号を足すときも同じ形にする。
- **フォームの入力値は文字列のまま持ち、送る直前に変換する**（`AdminTaskNewPage` の `FormValues` と `toInput`）。数値の欄を `number` の state にすると、入力途中の値や空欄を表せない。
- アプリ全体で要るのは、ログイン状態（`auth.tsx` の `AuthProvider`）と、承認待ちの件数（`pendingSubmissions.tsx`。運営の画面のナビとホームで共有する）と、お知らせの未読の件数（`unreadCount.tsx` の `UnreadCountProvider`。ヘッダーのベルとお知らせの一覧・詳細で共有し、ページを移っても捨てないため `App` の中で 1 つだけ持つ）の 3 つで、どれも Context にある。それ以外の Context やグローバルな状態の仕組みは足さない。

## データの読み込み

画面を開いたときの読み込みは `useLoad` に任せる。理由は、読み込み中・失敗・401 の区別と「古い応答で上書きしない」をまとめて引き受けてくれるから。

- 読み込み関数は部品の外に置くか、`useCallback` で依存（期間や ID）が変わったときだけ作り直す。毎回新しい関数を渡すと読み込みが止まらない。
- 失敗した応答は `if (!res.ok) throw responseError(res.status)` で例外にし、成功したら `packages/shared` の zod スキーマで `parse` する。こうすると 401 が `LoadError` / `LoadMore` で「ログインし直す」案内に変わる。書き込みの操作の結果では、429（レート制限）のとき `RATE_LIMITED_MESSAGE`（`apps/web/src/api.ts`）を出す（`TaskDetailPage` の操作、`adminApproval.tsx` の `failureMessage` が手本）。
- 404 を「見つかりません」として出したいときは、例外にせず値で返す（`UserPage` の `{ found: false }`、`TaskDetailPage` の `not_found`）。
- 上限で切った一覧（応答の `truncated` が true）の案内は、一覧と同じ描画で一覧のすぐ下に `<p className="text-sm text-ink-muted">` で出す。後から差し込まない（`Notice` は `role="status"` を持つので使わない）。文は並び順に合わせ、件数は `LIST_LIMIT` から組む（`TasksPage` の「新しい 200 件までを表示しています。」、`RankingPage` の「上位 200 人までを表示しています。」）。
- 型の上で出てこない状態コード（401・403・500）を比べるときは `const status: number = res.status;` と広げてから比べる。

自分で `useEffect` で読むしかない場合（操作のあとに読み直すなど）は、既存の 3 つの守りを使う。

1. **effect の後片付けで `ignore` を立てる**（`useLoad`、`auth.tsx`）。依存が変わった後に前の応答が届いても捨てる。
2. **世代番号を ref で持ち、最後に始めた読み込みの結果だけを使う**（`TaskDetailPage` の `generation`）。effect の外から読み直すときに要る。
3. **画面を離れたあとの応答で state を書き換えない**（`usePagedList` の `mounted`、`TaskDetailPage` の `aliveRef`）。

`AbortController` はこのリポジトリでは使っていない。通信自体を止める必要が出たときだけ、hc の第 2 引数の `init: { signal }` で渡せる。

読み込みと続きの取り方の具体的な形は `references/data-and-actions.md` にある。新しい一覧・詳細・操作を書くときに読む。

## hc の呼び方

- `apps/web/src/api.ts` の `client` を使い、`fetch` を直接書かない。
- **`useParams` の値は、`isId`（`apps/web/src/ids.ts`）を通してから `param` に渡す**。hc は `param` をエンコードせず URL に埋め込むので、`..%2F` を含む URL で別の API を呼ばせられる。`isId` を通った値はそのまま渡してよく、書き込みの操作には API の応答に入っている ID を使う。理由と細かい決まりは `hono-patterns` の「hc の `param` に渡す値」にある。
- `query` は hc が `URLSearchParams` で組み立てるので、エンコードは要らない。

## 操作（ボタンで API を呼ぶ）

二重送信・401・状態の食い違いの扱いはここが置き場所。`ux-checks` と `a11y-checks` はこの節を参照する。

- **二重送信は ref で止める**。state は次の描画まで変わらないので、同じ描画のうちに 2 回押されると両方通る。`TaskDetailPage` の `runningRef`、`useAdminAction` の `pending`、`usePagedList` の `inFlight` と同じく、関数の先頭で ref を見て返す。
- **押せない状態は `disabled` ではなく `aria-disabled` にする**。`disabled` にするとフォーカスが外れ、キーボードの利用者が迷う。`aria-disabled` はクリックを止めないので、必ず上の ref の判定と組み合わせる。見た目の扱いは `a11y-checks` を見る。
- **処理中は文言でも示す**（「送信中…」「投稿中…」）。
- **成功したら、サーバーの最新を読み直す**。応答が一部の項目だけのことがある（参加の API は自分の進捗だけを返す）。読み直しが終わるまで操作を受け付けない。
- **409 は「状態が変わっていた」なので、理由を伝えて読み直す**（`conflictMessage`）。404 も読み直して「見つかりません」に任せる。
- **結果は `ActionResult`（`components/ActionResult.tsx`）で出す**。`ActionResultValue`（`{ kind: "success" | "error", title, message? }` か `{ kind: "unauthorized" }`）を state に持って渡すと、結果が出たときにその囲みへフォーカスを移す。押したボタンが消える操作（行が一覧から消える、「やります」が「判定をお願いする」に替わる）でも、フォーカスが `body` に落ちない。囲みは `role="group"` で、結果の見出しを名前（`aria-labelledby`）、本文を説明（`aria-describedby`）にしてある。読み上げはこのフォーカスの移動の 1 回だけにするため、中の `Notice`・`SessionExpired` は `live={false}` にしている。結果の表示に `role="alert"`・`role="status"` を重ねない。`TaskDetailPage`、`AdminSubmissionsPage`、`AdminParticipantsPage` が使っている。
- **押すと読み込み中に替わって消えるボタン**（「もう一度読み込む」など）は、押したら先に `focusPageTitle()` でページの h1 へフォーカスを移す（`LoadError` は中でそうしている）。読み込み中と結果のあいだで h1 を作り直さない（`TaskDetailPage` は読み込み中・失敗・見つからないでも同じ位置に `PageTitle` を置いている）。
- **401 はログインし直す案内にする**。読み込みなら `LoadError` に `reason="unauthorized"`、操作なら `ActionResult` に `{ kind: "unauthorized" }` を渡すと、共通の `SessionExpired`（「ログインし直す」）が出る。「ログインしてください」の一文だけで終わらせない。
- **利用者には決まった文だけを見せ、例外の中身は `console.error` に残す**。`e.message` や「API が 500 を返しました」を画面に出さない。
- 運営の承認系の操作を足すときは `adminApproval.tsx` の `useAdminAction`・`ActionButton`・`RowConfirm` を使う。`ActionButton` は、行ごとに同じ名前のボタンが並んでも区別できるよう、読み上げ用に相手（「桃 花子 さんの『写真を撮る』」）を添えている。確認を挟まない操作で処理中の文言を出すときは `sendingLabel` を渡す。`useAdminAction` は、`onDone` が返した Promise が終わるまで次の操作を受け付けないので、`useLatestLoad` の `reload()` をそのまま返す（`AdminSubmissionsPage` は、成功した行を先に一覧から外して続けて承認できるようにするため、あえて返していない）。
- **確認の表示は `components/ConfirmAction.tsx` を使う。画面ごとに作らない。** 問いかけ（`question`）・補足（`detail`。元に戻せるか、戻すにはどうするかを書く）・確定ボタンの名前（`confirmLabel`。「辞退を確定する」のように操作名にする）・取り消せない操作なら確定ボタンを赤くする `danger`・やめるボタンの名前（`cancelLabel`、既定は「やめる」）・確認を開いたボタン（`opener`）・応答待ち（`busy`）を渡す。この部品が次を引き受けているので、使う側で同じことを書かない。
  - 開いたら問いかけの文にフォーカスを移す（確定ボタンには移さない）
  - `role="group"` で問いかけを名前にし、`role="status"` の中には置かない
  - Esc か「やめる」でやめ、`opener` へフォーカスを戻す
  - `busy` のあいだは確定ボタンを「送信中…」にし、やめられないようにする
- 使う側の決まり: `opener` は確認のあいだも画面に残す（消すとフォーカスの戻り先がなくなる）。確定したら応答が返るまで確認を開いたまま `busy` にし、結果が出たら閉じて `ActionResult` に結果を出す。二重送信は ref で止める（`ConfirmAction` は止めない）。確認を開いているあいだに、ほかの操作を受け付けるかも決める（`TaskDetailPage` は辞退の確認中に判定依頼・取り下げを受け付けない）。手本は `TaskDetailPage` の辞退、`LeaveGuard`、`adminApproval.tsx` の `RowConfirm`。

## フォーム

`apps/web/src/pages/AdminTaskNewPage.tsx` が手本で、お知らせの作成・編集（`AdminNotificationFormPage.tsx`）も同じ部品を使っている。入力欄の枠の `Field`・`RequirementMark`、aria 属性の `describedBy`、エラーの割り当ての `toFieldErrors`、`scrollBehavior` と、要約の文（`INVALID_INPUT_MESSAGE`・`FAILED_MESSAGE`）は `components/FormField.tsx`、送信の結果の `SubmitResult`（見出しと成功の本文を受け取る）と状態の型 `Submit` は `components/SubmitResult.tsx` に切り出してある。次のフォームもこれを使い、コピーして増やさない。`RadioOptions`・`toInteger` はまだ `AdminTaskNewPage.tsx` の中だけにあるので、使うときは同じように切り出す。「残り◯文字」の `RemainingCount`（`components/RemainingCount.tsx`）と入力欄の見た目の `inputClass`・`borderFor`（`components/formStyles.ts`）は、非承認の理由の入力欄（`adminApproval.tsx` の `ReasonConfirm`）と共有するために切り出してある。

`SubmitResult` と `ActionResult` の使い分け: ボタン 1 つで行う操作の結果は `ActionResult`。フォームの送信の結果は `SubmitResult` の形（成功なら作ったものへのリンク、失敗なら項目ごとのエラーへのリンクを並べた要約、401 なら `SessionExpired` に、ログインし直すと入力が消えることを添える。出たらフォーカスを移し、フォームの上にあるのでページの先頭までスクロールする）。囲みの作り（`role="group"`、見出しを名前・本文を説明、中は live にしない）は `ActionResult` と同じ。

- **送る前に、API と同じ zod スキーマ（`packages/shared`）で `safeParse` する**。決まりを画面とサーバーで二重に書かないため。「いま」で決まる決まり（締め切りは未来だけ）は、API と同じ `closesAtPastIssues(input, new Date())` も呼ぶ。スキーマに何を確かめさせるか（長さ・範囲・日時・Unicode）は `validation-checks` を見る。
- 整数の欄は `type="text"` + `inputMode="numeric"` にし、`toInteger` で直す（全角数字を半角に、数字だけの文字列のときだけ数値）。文字数の上限がある欄には「残り◯文字」を `taskTextLength` で出し、`aria-describedby` に含める（`RemainingCount`）。
- **API が 400 で返す `issues` を、同じ関数で項目のエラーに割り当てる**。どの欄にも結び付かないエラーは、直しようがないので「処理に失敗しました」側に倒し、中身は `console.error` に残す。
- 直し始めた項目のエラーは消す。隠れた欄にエラーを残さない。
- 成功したら、送った時点から変わっていない欄だけを空に戻す（`settleSent`。編集では、空の代わりに保存された内容にする）。作成で送った内容が残ったままだと、もう一度押して同じものを作ってしまう。
- 作成と編集は 1 つのフォームで共用する（`AdminTaskNewPage.tsx` の `TaskForm`、`AdminNotificationFormPage.tsx`）。変わったかどうかは、保存されている内容（`baseline`）と入力欄の値を比べて決める。部分更新の API には、変えた項目だけを送る（`changedInput`）。
- 入力の途中でほかのページへ移ろうとしたら（フォームの「戻る」・ナビのリンク・ブラウザの「戻る」）、消えてよいかを確かめる。フォームに `<LeaveGuard dirty={…} />`（`components/LeaveGuard.tsx`）を 1 つ置くだけでよい。送信に成功して自分で移るときは、`allowRef` を `true` にしてから移る。`alert` / `confirm` は使わない。再読み込みとタブを閉じる操作、ログアウトは止めない。
- `LeaveGuard` は `useBlocker` を使うので、`createBrowserRouter`（`routes.tsx`）の形のルーターでしか動かない。フォームを直接出すテストでは、`MemoryRouter` ではなく `createMemoryRouter` と `RouterProvider` を使う（`renderApp` はそうしている）。
- `<form noValidate onSubmit>` にして、ブラウザの検証の吹き出しではなく、自前のエラー表示に揃える。
- エラー時のフォーカス移動とエラーの要約、ラベルの関連付けは `a11y-checks` を見る。

## useEffect の使いどころ

effect は「React の外のものと同期する」ときだけ使う（`document.title`、フォーカス、スクロール、通信）。次のような用途には使わない。

- props や state から計算できる値を、別の state に写す。
- ボタンを押したときの処理を、state の変化を見て effect で走らせる（押した関数の中で直接やる）。
- `key` を変えれば済む「ID が変わったら全部初期化」。

## リスト・key・メモ化

- `key` には行の ID を使う（`entry.user.id`、`item.id`）。配列の添字は、並びが変わる一覧や行が消える一覧で使わない。
- `useMemo` / `memo` は、重い計算か、子に渡す値の同一性が意味を持つときだけ使う。`useLoad` に渡す関数と、Context の値（`auth.tsx`）は同一性が意味を持つので `useCallback` / `useMemo` にしている。それ以外で迷ったら付けない。
- React 19 なので、`ref` はふつうの props として受け取る（`forwardRef` は要らない）。Context は `<AuthContext value={...}>` の形で渡している。

## 見た目（Tailwind と index.css のテーマ）

- **色は `apps/web/src/index.css` の `@theme` で決めたものだけを使い、色コードを直書きしない**（`text-ink`、`text-ink-muted`、`bg-cream`、`bg-sand-50`、`bg-pink-300`、`text-pink-700` など）。Tailwind 既定の色（`gray-*`・`blue-*` など）は消してあり、書いても CSS が出ない（エラーにもならないので見落としやすい）。
- 白い面は `rounded-3xl bg-white shadow-soft`（`Card`）、ボタンや小さなラベルは `rounded-full`。数字は `font-num`（Fredoka）。
- ロゴのピンク `#F09DC1` は `pink-300`。白い文字を載せない（コントラスト比 2.04）。上の文字は `pink-900`。色の組み合わせを新しく作るときは `a11y-checks` の表で確かめる。
- ボタンは `solid`（そのページで一番大事な操作 1 つ）→ `outline` → `text` の順に使い分ける。`danger`（赤）は、確認の中の、取り消せない操作の確定ボタンだけに使う（`ConfirmAction` の `danger`）。
- 長い英数字（GitHub のユーザー名、タスク名、URL）が入る要素には `min-w-0 break-all` を付ける（既存の `UserLink`、`TaskDetailPage` の説明と同じ）。
- 新しいクラスを付けたら `pnpm fmt` でクラスの順番を揃える。

## テスト

画面のテストは、部品やページの隣に `◯◯.test.tsx` を置く。道具は `apps/web/test/fake-api.tsx`（`mockApi`、`renderApp`、`deferred`、`callsTo`、`me`、`publicUser`）と `apps/web/test/tasks.ts`（`mockApiInOrder`、`memberTask`、`myProgress`、`callsOf`）。

- 要素は利用者に見えるもので探す。優先順は `getByRole`（name 付き）→ `getByLabelText` → `getByText`。`querySelector` やクラス名で探さない。見た目（クラス）はテストしない。
- 操作は `userEvent` で行う。
- jest-dom は入っていない。`toBeInTheDocument` などは使えないので、`toBeTruthy()`、`expect(screen.queryByRole(…)).toBeNull()`、`getAttribute("aria-…")`、`document.activeElement` で確かめる。`describe` / `test` / `expect` / `vi` は `vitest` から import する（globals は切ってある）。
- 失敗を試すテストでは `vi.spyOn(console, "error").mockImplementation(() => {})` で出力を黙らせる。
- 古い応答・アンマウント後の応答・二重押しは、`deferred` で応答を止めて再現する。

具体的な書き方（遅れて届く応答、二重送信、401、フォームのエラー）は `references/testing.md` にある。テストを書く・直すときに読む。

## 書き終えたら

`pnpm fmt`、`pnpm lint`、`pnpm typecheck`、`pnpm test`（1 つだけなら `pnpm --filter @app/web test`）を実行し、結果を報告する。技術スタックやライブラリのバージョンは変えない。必要だと思ったら、変えずに理由と選択肢を示して相談する。
