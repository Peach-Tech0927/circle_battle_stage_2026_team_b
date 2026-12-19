# 読み込みと操作の形

SKILL.md の「データの読み込み」「操作」の補足。新しく書くより、ここに挙げた既存のファイルを開いて同じ形にするほうが確実。

## 目次

1. 一覧・詳細を開いたときに読む（`useLoad`）
2. URL の値で読むものを変える
3. 404 を「見つかりません」にする
4. 「もっと見る」（`usePagedList`）
5. 一部だけ失敗してよい読み込み
6. 操作して読み直す
7. 運営の承認系の操作

## 1. 一覧・詳細を開いたときに読む

手本: `apps/web/src/pages/TasksPage.tsx`

- 読み込み関数を部品の外に置く。依存がないので、毎回同じ関数になり `useLoad` が 1 回だけ読む。
- 関数の中は「呼ぶ → `!res.ok` なら `throw responseError(res.status)` → zod で `parse`」の 3 段。
- 描画は `state.status` で `loading` / `error` / `ok` に分け、`Loading`・`LoadError`（`title` と `reason` と `onRetry={retry}`）・本体を出す。
- 空のときの文を本体の中で必ず出す（「いまは◯◯がありません。」）。

## 2. URL の値で読むものを変える

手本: `apps/web/src/pages/RankingPage.tsx`（クエリ）、`apps/web/src/pages/UserPage.tsx`（パス）

- クエリは `useSearchParams` で読み、知らない値は既定値に倒す関数を通す（`periodFrom`）。
- 読み込み関数は `useCallback(..., [period])` で、値が変わったときだけ作り直す。`useLoad` は関数が変わると読み直し、前の関数の結果は「読み込み中」として扱うので、切り替え直後に前の期間の一覧が一瞬出ることもない。
- パスの値（`useParams`）は、外側の部品で `isId`（`apps/web/src/ids.ts`）を確かめ、合わなければ API を呼ばずに「見つかりません」を出す。合えば `key` に使って中身を作り直す。`UserPage` → `if (!isId(userId)) return <UserNotFound />;` → `UserPageContent key={userId}`。
- `isId` を通った値は、そのまま hc の `param` に渡してよい。書き込みの操作には、読み込んだ応答の ID を使う（決まりは `hono-patterns` の「hc の `param` に渡す値」）。

## 3. 404 を「見つかりません」にする

手本: `UserPage.tsx` の `loadProfile`、`TaskDetailPage.tsx` の `fetchDetail`

- 404 は例外にせず、`{ found: false }` や `{ state: "not_found" }` のような値で返す。
- 画面では `PageTitle` に「◯◯が見つかりません」と理由の候補を書き、戻り先のリンク（`ButtonLink variant="outline"`）を置く。

## 4. 「もっと見る」

手本: `apps/web/src/pages/TimelineSection.tsx`、`UserPage.tsx` の `UserHistoryList`

- 最初のページは `useLoad` で読み、読めたら子の部品に `first` として渡す。子で `usePagedList(first, fetchPage)` を呼ぶ。
- `fetchPage` は `cursor` を受け取る関数。依存があれば `useCallback`。
- 一覧の下に `LoadMore` を置き、`hasMore`・`loading`・`error`・`onLoadMore` をそのまま渡す。401 なら `LoadMore` が再ログインの案内に替わる。
- `usePagedList` は二重押し、ID の重複、送ったときと違う続きを待っている場合の古い応答、画面を離れたあとの応答を引き受けている。自前で同じことを書かない。

## 5. 一部だけ失敗してよい読み込み

手本: `RankingPage.tsx` の `RisingSection`

- 補助的な欄は別の `useLoad` にして、失敗しても本体は出す。`LoadError` の `title` で、どの欄が読めなかったかを言い分ける。
- 逆に、2 つの API の両方が揃わないと意味がない画面は 1 つの関数で `Promise.all` する。そのときも `responseError` を使い、どちらかが 401 なら 401 として例外にする（`AdminSubmissionsPage` の `fetchLists` が手本）。

## 6. 操作して読み直す

手本: `apps/web/src/pages/TaskDetailPage.tsx` の `run` と `reload`

流れ:

1. `runningRef.current` が立っていれば何もしない。立てて、`setRunning(action)`、前の結果を消す。送り先は URL の値ではなく、読み込んだタスクの ID（`load.task.id`）。
2. 呼ぶ前に、その時点の `aliveRef.current` を控える。応答のあとで `alive.current` が false なら、何もせず終える（別のタスクへ移ったあとの応答で、新しい画面を書き換えない）。
3. 確認（辞退）を開いたまま待っていたなら、ここで閉じる。`res.ok` なら成功の結果を出し、`await reload()` でサーバーの最新を読み直す。読み直しが終わるまで `runningRef` を下ろさない。
4. 409 は本文を `conflictMessage` で文にし、「最新の状態を表示しています。」を添えて読み直す。404 は読み直す。401 は `setResult({ kind: "unauthorized" })` にして、`ActionResult` に「ログインし直す」の案内を出させる。
5. それ以外は例外にして `catch` で `console.error` に残し、決まった文（「処理に失敗しました。もう一度お試しください。」）を出す。
6. `finally` で ref と state を下ろす。

結果は `<ActionResult result={result} />` で出す。結果が出るとその囲みへフォーカスが移り、囲みの名前（結果の見出し）と説明（本文）が読まれる。結果の表示に `role="alert"`・`role="status"` を重ねない。

`reload` は世代番号（`generation`）を増やしてから読み、戻ったときに番号が最新のときだけ `setLoad` する。表示中の内容は読み終わるまで残す（ちらつかせない）。

## 7. 運営の承認系の操作

手本: `apps/web/src/pages/adminApproval.tsx` の `useAdminAction`、`ActionButton`、`RowConfirm`（中で共通の `components/ConfirmAction.tsx` を使う）と、結果の `components/ActionResult.tsx`

- 承認・非承認・取り消しを足すときはこれらを使う。二重送信の防止（`pending`）、行の中の確認、Esc でやめる、やめたら開いたボタンへフォーカスを戻す、結果へフォーカスを移す、401 を「ログインし直す」にする、を引き受けている。
- 一覧の読み込みは同じファイルの `useLatestLoad`（読み直しのあいだ前の一覧を出したまま。失敗の表示からやり直したときは読み込み中に戻す）。日時・ポイント・名前は `format.ts`・`Points`・`UserLink` を使う。
- 承認以外の確認（辞退、入力の途中の「戻る」など）も、同じ `ConfirmAction` を使う。使い方と使う側の決まりは SKILL.md の「操作」。
