# アクセシビリティをテストで守る

SKILL.md の「テスト」の補足。直したアクセシビリティの性質が、あとの変更で壊れないようにテストを足すときに読む。テストの道具全般（`renderApp`、`mockApi`、`deferred`）は `react-patterns` の `references/testing.md` を見る。

## 前提

- jest-dom と axe は入っていない。足す提案もしない。`toHaveFocus`・`toHaveAccessibleName`・`toHaveAttribute` は使えないので、次で確かめる。
  - フォーカス: `expect(document.activeElement).toBe(el)`
  - 属性: `expect(el.getAttribute("aria-invalid")).toBe("true")`
  - 名前: `getByRole(役割, { name })` で見つかること自体が、名前が付いている証拠になる
- `describe`・`test`・`expect`・`vi` は `vitest` から import する。

## 何を確かめるか（観点ごとの書き方）

### 名前と役割

`getByRole` で、役割と名前の両方を指定して探す。見つからなければテストが落ちるので、ボタンがリンクに変わった・名前がなくなった、に気づける。

- ボタンとリンク: `getByRole("button", { name: "辞退する" })`、`getByRole("link", { name: "運営 太郎" })`。移動するものが `link` で、その場で動くものが `button` であることも、これで固定できる。
- 見出し: `getByRole("heading", { level: 1, name: "タスク" })`。段（`level`）も指定する。
- 一覧: `getByRole("list", { name: "累計のランキング" })`。
- まとまり: `getByRole("group", { name: /定員/ })`（`fieldset` + `legend`）。
- 現在地: `expect(link.getAttribute("aria-current")).toBe("page")`（`RankingPage.test.tsx`、`TasksPage.test.tsx`）。

### ラベルとエラーの関連付け

- ラベル: `getByLabelText(/タイトル/)` で入力欄が見つかること。
- エラーの印: 送信後に `expect(input.getAttribute("aria-invalid")).toBe("true")`（`AdminTaskNewPage.test.tsx`）。
- エラー文が欄に結び付いていること: `aria-describedby` の ID を空白で分け、そのどれかの要素の文にエラーが含まれることを確かめる。

```ts
const input = screen.getByLabelText(/タイトル/);
const described = (input.getAttribute("aria-describedby") ?? "")
  .split(" ")
  .map((id) => document.getElementById(id)?.textContent ?? "")
  .join(" ");
expect(described).toContain("タイトルを入力してください");
```

- 直し始めたら印が消えること: 入力後に `expect(input.getAttribute("aria-invalid")).toBeNull()`。

### フォーカスの行き先

- エラー時: 送信ボタンを押したあと、`document.activeElement` がエラーの要約か最初のエラーの欄であること。送信ボタンのままでないこと（`not.toBe(submitButton)`）。
- 確認を開いた / やめた / Esc: `AdminSubmissionsPage.test.tsx` の「非承認は行の中に確認を出し…」、`TaskDetailPage.test.tsx` の「辞退は確認を挟み…」、`AdminTaskNewPage.test.tsx` の「入力の途中なら確認を出し…」が手本。`userEvent.keyboard("{Escape}")` で閉じ、開いたボタンに戻ることを確かめる。
- 確認の初期フォーカス（取り消せない操作）: 開いた直後の `document.activeElement` が問いかけの文で、確定ボタンでないこと。
- 確定して応答を待つあいだ: 確認が開いたまま確定ボタンが「送信中…」になり、Esc でも閉じないこと。応答が返ったら閉じて、結果の囲みにフォーカスがあること（`TaskDetailPage.test.tsx`「辞退を確定したら、応答が返るまで…」）。
- エラーの要約: `AdminTaskNewPage.test.tsx` の「投稿に失敗すると、要約にフォーカスが移り…」「続けて 2 回失敗しても…」「要約のリンクを押すと…」。
- 要素が消えたとき: 操作のあと `expect(document.activeElement).not.toBe(document.body)` と、行き先の要素であることを確かめる。「もっと見る」が最後のページで消える場合は、`deferred` で続きの応答を止めてから押し、`nextCursor: null` の応答を返したあとに、「すべて表示しました。」にフォーカスがあることを確かめる。
- 成功して行が消えたとき: 結果の表示の囲みにフォーカスがあること。`apps/web/test/result.ts` の `findResult(見出し)` が、名前の付いた group を探し、そこにフォーカスがあることと、中に `alert`・`status` がないことを確かめる。本文は `describedText(group)`（`aria-describedby` の先の文）で確かめる（`AdminSubmissionsPage.test.tsx`）。
- 押すと読み込み中に替わって消えるボタン: 応答を `deferred` で止めたまま h1 にフォーカスがあり、読み込みが済んでも同じ h1 のままであること（`pages/RetryFocus.test.tsx`、`App.test.tsx`）。
- ページを移ったとき: `components/PageTitle.test.tsx` が手本。`renderApp` の `navigate` で移り、移った先の h1 に `document.activeElement` があること。読み込み後に見出しの文が変わっても、クエリだけが変わっても、フォーカスが動かないこと。見出しへのフォーカスは「直前のページ」で決まるので、`apps/web/test/setup.ts` がテストごとに `resetPageTitleForTest` を呼んでいる。非同期の表示のあとのフォーカスは `waitFor` で待つ（すぐに確かめると、実行の順番で落ちることがある）。

### キーボード

- `await userEvent.tab()` で Tab を押し、`document.activeElement` の順を確かめられる。押せない状態（`aria-disabled="true"`）のボタンにもフォーカスが届くことを確かめると、`disabled` への置き換えに気づける。
- Enter / Space で動くこと: フォーカスを当てて `await userEvent.keyboard("{Enter}")`。

### 押せないボタン

- 処理中: `expect(button.getAttribute("aria-disabled")).toBe("true")`、終わったら `"false"`（`AdminSubmissionsPage.test.tsx`）。
- 押しても送らないこと: 押したあと `callsOf(fetchMock)` に増えていないこと（`TaskDetailPage.test.tsx`）。

### 読み上げへの通知

- `Notice` を単独で出す場所（読み込みの失敗など）: `await screen.findByRole("alert")` / `findByRole("status")` の `textContent` に文が含まれること（`Notice.test.tsx`）。エラーが `alert`、成功が `status` であることも固定できる。
- 操作の結果（`ActionResult`・`SubmitResult`）は live region ではないので、`findByRole("status")` で待たない。上の「フォーカスの行き先」の `findResult` と `describedText` を使う。
- 読み上げの文と見える文が違うところ（`Points` など）は、`apps/web/test/text.ts` の `visibleText`（`sr-only` を除く）と `spokenText`（`aria-hidden` の中を除く）で分けて確かめる。`textContent` は両方を含む（「30pt30ポイント」）。
- 常設の live region に直したら、結果が出る前から `getByRole("status")` が存在し、中身が空であることも確かめる。
- 確認の UI を `status` の外に出したら、確認を開いたときに `queryByRole("status")` の中に確定ボタンがないこと（`within(status).queryByRole("button")` が `null`）。

### 動き（reduced-motion）

jsdom にはもともと `window.matchMedia` がなく、`window.scrollTo` は `apps/web/test/setup.ts` で何もしない関数に置き換えてある。`matchMedia` がないので `vi.spyOn(window, "matchMedia")` は使えない。テストの中で代入し、終わったら消す。手本は `AdminTaskNewPage.test.tsx` の「動きを減らす設定なら、先頭へのスクロールを一瞬で済ませる」。

```ts
const scrollTo = vi.spyOn(window, "scrollTo");
window.matchMedia = vi.fn((query: string) => ({ matches: true, media: query })) as never;
try {
  // …エラーを出す操作…
  expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "auto" });
} finally {
  // jsdom にはもともと matchMedia がない
  delete (window as { matchMedia?: unknown }).matchMedia;
}
```

## テストで確かめられないもの

コントラスト比、フォーカス枠の見え方、320px でのリフロー、実際の読み上げの聞こえ方は、jsdom では確かめられない（スタイルを計算しないため）。`references/contrast.md` の表と、ブラウザ・読み上げソフトでの確認に任せ、報告では「未確認」と分けて書く。
