# 画面のテストの書き方（apps/web）

SKILL.md の「テスト」の補足。docs/development.md の「画面のテストの書き方」と合わせて読む。下の手本のファイルを開いて、同じ形で書くのが一番早い。

## 目次

1. 前提（入っているもの・いないもの）
2. どう表示するか
3. 要素の探し方
4. 状況ごとの手本
5. アクセシビリティを確かめるテスト

## 1. 前提

- Vitest + React Testing Library + `@testing-library/user-event` + jsdom。設定は `apps/web/vitest.config.ts`、後片付けは `apps/web/test/setup.ts`（`cleanup`・`vi.restoreAllMocks`・`resetPageTitleForTest` をテストごとに呼ぶ。`window.scrollTo` は何もしない関数に置き換え済み。jsdom には `window.matchMedia` がない）。
- **globals は切ってある**。`describe`・`test`・`expect`・`vi` は `vitest` から import する。
- **jest-dom と axe は入っていない**。`toBeInTheDocument`・`toHaveFocus`・`toHaveAccessibleName`・`toBeDisabled` は使えない。ライブラリを足す提案もしない。代わりに次で確かめる。
  - ある: `expect(screen.getByRole(…)).toBeTruthy()` か `findByRole` を `await` する
  - ない: `expect(screen.queryByRole(…)).toBeNull()`
  - 属性: `expect(el.getAttribute("aria-invalid")).toBe("true")`
  - フォーカス: `expect(document.activeElement).toBe(el)`
  - 文: `el.textContent` に `toContain`
  - 入力値: `expect(input).toHaveProperty("value", "…")`
- 見た目（クラス・色）はテストしない。

## 2. どう表示するか

- ログインが要るページは `renderApp("/tasks/t1")`（`apps/web/test/fake-api.tsx`）。ルートの登録も一緒に確かめられ、`navigate` を返すので表示したまま別の URL へ移れる（`act(() => { void navigate("/tasks/t2"); })`）。
- API は `mockApi({ "GET /api/ranking": (url) => Response.json(…) })` で差し替える。用意していない API が呼ばれると例外になる。`GET /api/auth/me` は用意しなければログイン中の `me` を返す。ヘッダーのベルがページを移るたびに読む `GET /api/notifications/unread-count`（`UNREAD_COUNT_KEY`）も、用意しなければ 0 件を返す（`callsOf` からも除いてある）。件数を変えて試すときだけ用意する。運営として試すときは `"GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } })` を足す。
- 同じ API に呼ぶたび違う応答を返すときは `mockApiInOrder`（`apps/web/test/tasks.ts`）。用意した数より多く呼ばれると例外になるので、余計な読み直しにも気づける。
- 呼ばれた API は `callsTo(fetchMock, "/api/…")`（URL の一覧）や `callsOf(fetchMock)`（「メソッド パス」の一覧）で確かめる。
- 部品だけを試すときは `render(<MemoryRouter>…</MemoryRouter>)`（`AdminTaskNewPage.test.tsx` の `renderPage`）。
- タスクの応答の見本は `memberTask({...上書き})` と `myProgress("submitted")`、ユーザーは `publicUser("a", "あおい")`。

## 3. 要素の探し方

利用者や支援技術から見えるもので探す。そうすると、ラベルや名前が壊れたときにテストも落ちる。

1. `getByRole("button", { name: "投稿" })`、`getByRole("heading", { level: 1, name: … })`、`getByRole("list", { name: "累計のランキング" })`、`getByRole("group", { name: /定員/ })`
2. `getByLabelText(/タイトル/)`（※必須 の印がラベルに入るので正規表現にする）
3. `getByText("＊タイトルを入力してください")`
4. 範囲を絞るときは `within(…)`。同じ名前の「あり」が 2 つあるときに、まとまり（fieldset）で絞っている例が `AdminTaskNewPage.test.tsx` にある。

`container.querySelector`、クラス名、`data-testid` は使わない。どうしても名前で探せないときは、まず要素に名前（ラベル・`aria-label`・見出し）が足りていないことを疑う。

## 4. 状況ごとの手本

| 確かめたいこと                                                     | 手本                                                                                                       |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| 期間を切り替えたあとに、前の期間の応答が遅れて届いても上書きしない | `RankingPage.test.tsx`（`deferred` で止め、切り替えてから `resolve`、`setTimeout(0)` を待って確かめる）    |
| 応答待ちに 2 回押しても 1 回しか送らない                           | `TaskDetailPage.test.tsx`「応答を待つあいだにボタンを 2 回押しても…」（`userEvent.dblClick` と `callsOf`） |
| 操作のあとの読み直しが終わるまで次を送らない                       | `TaskDetailPage.test.tsx`「操作のあとの読み直しが終わるまでは…」                                           |
| 別のページへ移ったあとに前のページの応答が届いても書き換えない     | `TaskDetailPage.test.tsx`「別のタスクへの移動」                                                            |
| 「もっと見る」の重複・古い応答                                     | `TimelineSection.test.tsx`、`UserPage.test.tsx`                                                            |
| 401 で再ログインの案内を出し、押すとログインページへ移る           | `SessionExpired.test.tsx`（`/api/auth/me` の答えを途中で未ログインに変える）                               |
| フォームの事前検証と、API の `issues` の割り当て                   | `AdminTaskNewPage.test.tsx`                                                                                |
| 失敗したらエラーの要約へフォーカス、要約のリンクで欄へ移る         | `AdminTaskNewPage.test.tsx`「投稿に失敗すると、要約にフォーカスが移り…」                                   |
| 行の中の確認・Esc・フォーカスの戻り・結果へのフォーカス            | `AdminSubmissionsPage.test.tsx`                                                                            |
| `ConfirmAction` の初期フォーカス・「送信中…」・確認中の他の操作    | `TaskDetailPage.test.tsx`「辞退は確認を挟み…」「辞退を確定したら、応答が返るまで…」                        |
| 操作の 401 で「ログインし直す」を出す                              | `TaskDetailPage.test.tsx`「操作が 401 なら…」                                                              |
| 操作の送り先が URL の値ではなく応答の ID                           | `TaskDetailPage.test.tsx`「操作は URL の値ではなく、読み込んだタスクの ID に送る」                         |
| ページを移ったときの見出しへのフォーカス                           | `components/PageTitle.test.tsx`（`setup.ts` がテストごとに `resetPageTitleForTest` を呼ぶ）                |

遅れて届く応答のテストの型:

1. `const pending = deferred<Response>();` を作り、その API の handler で `pending.promise` を返す。
2. 画面を操作して、応答待ちの状態にする（切り替える・移動する・押す）。
3. `pending.resolve(Response.json(…))`（失敗なら `new Response(null, { status: 500 })`）。
4. 古い応答の処理が終わるのを `await new Promise((r) => setTimeout(r, 0))` で待つ。
5. 新しい表示のままであること、古い結果の文が出ていないこと（`queryByText(…)).toBeNull()`）を確かめる。

失敗を試すテストでは、最初に `vi.spyOn(console, "error").mockImplementation(() => {})` を呼んでおく。

## 5. アクセシビリティを確かめるテスト

ラベル・エラーの関連付け・フォーカスの行き先・live region をテストで守る書き方は、`a11y-checks` の `references/testing-a11y.md` にまとめてある。
