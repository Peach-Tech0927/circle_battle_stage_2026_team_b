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
- 確認を開いた / やめた / Esc: `AdminSubmissionsPage.test.tsx` の「非承認は行の中に確認を出し…」が手本。`userEvent.keyboard("{Escape}")` で閉じ、開いたボタンに戻ることを確かめる。
- 確認の初期フォーカス（取り消せない操作）: 開いた直後の `document.activeElement` が確定ボタンでないこと。
- 要素が消えたとき: 操作のあと `expect(document.activeElement).not.toBe(document.body)` と、行き先の要素であることを確かめる。「もっと見る」が最後のページで消える場合は、`deferred` で続きの応答を止めてから押し、`nextCursor: null` の応答を返したあとに確かめる。
- 成功して行が消えたとき: 結果の表示の囲みにフォーカスがあること（`AdminSubmissionsPage.test.tsx` の `notice.parentElement` の確かめ方）。
- ページを移ったとき: `renderApp` の `navigate` で移り、移った先の h1 に `document.activeElement` があること。読み込み後に見出しの文が変わる画面では、読み込みが終わってもフォーカスが動かないこと。

### キーボード

- `await userEvent.tab()` で Tab を押し、`document.activeElement` の順を確かめられる。押せない状態（`aria-disabled="true"`）のボタンにもフォーカスが届くことを確かめると、`disabled` への置き換えに気づける。
- Enter / Space で動くこと: フォーカスを当てて `await userEvent.keyboard("{Enter}")`。

### 押せないボタン

- 処理中: `expect(button.getAttribute("aria-disabled")).toBe("true")`、終わったら `"false"`（`AdminSubmissionsPage.test.tsx`）。
- 押しても送らないこと: 押したあと `callsOf(fetchMock)` に増えていないこと（`TaskDetailPage.test.tsx`）。

### 読み上げへの通知

- 結果: `await screen.findByRole("status")` / `findByRole("alert")` の `textContent` に文が含まれること（`Notice.test.tsx`）。エラーが `alert`、成功が `status` であることも固定できる。
- 常設の live region に直したら、結果が出る前から `getByRole("status")` が存在し、中身が空であることも確かめる。
- 確認の UI を `status` の外に出したら、確認を開いたときに `queryByRole("status")` の中に確定ボタンがないこと（`within(status).queryByRole("button")` が `null`）。

### 動き（reduced-motion）

jsdom の `matchMedia("(prefers-reduced-motion: reduce)")` は `matches: false` を返し、`window.scrollTo` は `apps/web/test/setup.ts` で何もしない関数に置き換えてある。動きを減らす設定のときにアニメーションしないことを確かめるなら、両方を差し替える。下の例は、スクロールの前に reduced-motion を見て `behavior` を `"auto"` に切り替える実装を入れたあとに使う形（その実装がまだなければ、このテストは落ちる）。

```ts
vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
// …エラーを出す操作…
expect(scrollTo.mock.calls[0]?.[0]).toEqual({ top: 0, behavior: "auto" });
```

## テストで確かめられないもの

コントラスト比、フォーカス枠の見え方、320px でのリフロー、実際の読み上げの聞こえ方は、jsdom では確かめられない（スタイルを計算しないため）。`references/contrast.md` の表と、ブラウザ・読み上げソフトでの確認に任せ、報告では「未確認」と分けて書く。
