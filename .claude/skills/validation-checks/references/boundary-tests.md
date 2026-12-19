# 境界値のテストの書き方

SKILL.md の「境界値のテスト」の詳しい版。スキーマを足した・変えたとき、入力まわりのテストが足りているかを見るときに読む。

## 目次

1. どこに何を書くか
2. スキーマのテスト（packages/shared）
3. API のテスト（apps/api/test）
4. 画面のテスト（apps/web）
5. 書き忘れやすい境界

## 1. どこに何を書くか

| 何を確かめるか                                      | 置き場所                         | 理由                                                       |
| --------------------------------------------------- | -------------------------------- | ---------------------------------------------------------- |
| 各項目の上限・下限・形式・Unicode                   | `packages/shared/src/◯◯.test.ts` | Node で速く動く。API と画面の両方の決まりを 1 か所で守れる |
| エラーの形・ステータス・Content-Type・DB に入った値 | `apps/api/test/◯◯.test.ts`       | HTTP と DB を通したときだけ分かる                          |
| エラーが項目の下に出るか・送らずに止まるか          | `apps/web/src/pages/◯◯.test.tsx` | 利用者に見える動き                                         |

同じ境界を 3 か所で全部書かない。スキーマで細かく、API と画面では代表を 1 つずつにする。

## 2. スキーマのテスト（packages/shared）

既存の `packages/shared/src/index.test.ts` の形に合わせる。正しい入力を 1 つ用意し、1 項目だけ変えて、その項目のエラーだけが出ることを確かめる。

```ts
import { describe, expect, test } from "vitest";
import { createTaskSchema } from "./index";

const valid = {
  title: "部室の掃除",
  description: "机と床をきれいにする",
  rewardPoints: 100,
  status: "open",
  capacity: 3,
  closesAt: "2026-12-31T09:00:00.000Z",
  type: "contribution",
} as const;

const parse = (override: Record<string, unknown>) =>
  createTaskSchema.safeParse({ ...valid, ...override });

/** 失敗したときに、どの項目のエラーかを返す（成功したら undefined） */
function errorPaths(override: Record<string, unknown>) {
  const result = parse(override);
  return result.success ? undefined : result.error.issues.map((issue) => issue.path[0]);
}

describe("タイトル", () => {
  test("50 文字は通る", () => {
    expect(parse({ title: "あ".repeat(50) }).success).toBe(true);
  });
  test("51 文字は断る", () => {
    expect(errorPaths({ title: "あ".repeat(51) })).toEqual(["title"]);
  });
  test("前後の空白は取って保存する", () => {
    expect(parse({ title: "  掃除  " }).data?.title).toBe("掃除");
  });
  test.each([
    ["空", ""],
    ["空白だけ", "   "],
    ["全角スペースだけ", "\u3000"],
    ["ゼロ幅スペースだけ", "\u200b\u200b"],
  ])("%s は断る", (_, title) => {
    expect(errorPaths({ title })).toEqual(["title"]);
  });
  test.each([
    ["単独サロゲート", "a\ud800"],
    ["改行", "a\nb"],
    ["NUL", "a\u0000b"],
    ["双方向制御文字（RLO）", "a\u202eb"],
  ])("%s を含むと断る", (_, title) => {
    expect(errorPaths({ title })).toEqual(["title"]);
  });
  test("絵文字はコードポイントで数える（ZWJ の家族の絵文字は 5 文字）", () => {
    expect(parse({ title: "👨‍👩‍👧".repeat(10) }).success).toBe(true); // 50
    expect(errorPaths({ title: `${"👨‍👩‍👧".repeat(10)}a` })).toEqual(["title"]); // 51
  });
});

describe("数値", () => {
  test.each([1, 10000])("%i は通る", (rewardPoints) => {
    expect(parse({ rewardPoints }).success).toBe(true);
  });
  test.each([0, 10001, 1.5, Number.NaN, "100", null])("%s は断る", (rewardPoints) => {
    expect(errorPaths({ rewardPoints })).toEqual(["rewardPoints"]);
  });
});

describe("日時", () => {
  test.each([
    ["ミリ秒なし", "2026-12-31T09:00:00Z"],
    ["+09:00 付き", "2026-12-31T18:00:00.000+09:00"],
    ["実在しない日付", "2026-02-30T09:00:00.000Z"],
    ["日付だけ", "2026-12-31"],
  ])("%s は断る", (_, closesAt) => {
    expect(errorPaths({ closesAt })).toEqual(["closesAt"]);
  });
});

// サーバーが決める項目は、送られてきたら断る（strictObject）
test.each(["id", "createdBy", "createdAt", "updatedAt"])("%s を送ると断る", (key) => {
  expect(parse({ [key]: "x" }).success).toBe(false);
});
```

- タイトル・説明は `taskText` がゼロ幅スペースだけ・単独サロゲート・双方向制御文字を断る。改行はタイトルだけ断り、説明は改行とタブを許して `\r\n`・`\r` を `\n` にそろえる。新しい文字列の項目で同じテストを書くときは、その項目のスキーマも同じ検査をしているか先に確かめる（していなければ、テストは**通ってしまう**ので、スキーマの修正と一緒に足す）。
- 1 項目にエラーが 1 件だけ出ることも確かめる（`toEqual(["title"])` は、同じ項目のエラーが 2 件あると `["title", "title"]` になって落ちる）。
- 「いま」に依存する検証（締め切りは未来だけ、など）はスキーマに入れず、「いま」を受け取る関数にして、テストでは固定の時刻を渡す。既存の `closesAtPastIssues(input, now)` がその形。

```ts
import { closesAtPastIssues } from "./index";

test("いまちょうどと、いまより前の締め切りは断る", () => {
  const now = new Date("2026-12-19T00:00:00.000Z");
  expect(closesAtPastIssues({ closesAt: "2026-12-19T00:00:00.000Z" }, now)).toHaveLength(1);
  expect(closesAtPastIssues({ closesAt: "2026-12-19T00:00:00.001Z" }, now)).toEqual([]);
});
```

## 3. API のテスト（apps/api/test）

道具は `apps/api/test/helpers.ts`（hono-patterns スキルの `references/testing.md` に一覧がある）。

```ts
test("不正な入力は 400 invalid_input で、どの項目が悪いかが返る", async () => {
  const { cookie } = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...validInput, title: "あ".repeat(51) },
    cookie,
  );
  expect(res.status).toBe(400);
  const body = (await res.json()) as { ok: false; error: string; issues: { path: string[] }[] };
  expect(body).toMatchObject({ ok: false, error: "invalid_input" });
  expect(body.issues.map((issue) => issue.path[0])).toEqual(["title"]);
});

test("Content-Type が JSON でない本文は 415", async () => {
  const { cookie } = await loginAsAdmin();
  const res = await request("/api/admin/tasks", {
    method: "POST",
    headers: { "Content-Type": "text/plain", Cookie: cookie },
    body: JSON.stringify(validInput),
  });
  // jsonInput を通らないルートでは 400（全項目が必須のエラー）になる。JSON を受けるルートを足したらこのテストも足す
  expect(res.status).toBe(415);
});

test("前後の空白は取って保存される", async () => {
  const { cookie } = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...validInput, title: "  掃除  " },
    cookie,
  );
  const task = (await res.json()) as Task;
  const row = await env.DB.prepare("SELECT title FROM tasks WHERE id = ?")
    .bind(task.id)
    .first<{ title: string }>();
  expect(row?.title).toBe("掃除");
});
```

Content-Type なし・413 の書き方と、API のテストで締め切りを `Date.now()` からの相対で作る理由は、hono-patterns の `references/testing.md` の「新しいルートで最低限書くテスト」にある。

確かめること:

- 400 のとき DB に何も入っていない
- `issues[].path` が画面の入力欄の名前と同じ
- 編集 API でも同じ境界で断る（作成だけ確かめて終わらない）
- クエリ（`?period=`、`?cursor=`）の不正な値で、決めた `error`（`invalid_period`、`invalid_cursor`）が返る

## 4. 画面のテスト（apps/web）

- React Testing Library で、ラベルやボタンの名前で要素を探す（`screen.getByLabelText("タイトル")`、`screen.getByRole("button", { name: "投稿" })`）。
- 入力は `@testing-library/user-event`。API は `fetch` を `vi.spyOn` で差し替えるか、`apps/web/test/fake-api.tsx` の `mockApi` を使う。
- 確かめること: 不正な入力では API を呼ばない / エラーが項目の下に出る / API の 400 の `issues` も項目の下に出る。見本は `apps/web/src/pages/AdminTaskNewPage.test.tsx`。
- 見た目（色やクラス）はテストしない。

## 5. 書き忘れやすい境界

- 上限ちょうど（通る）と 1 つ超え（断る）の**両方**
- 下限ちょうどと 1 つ下（0、空文字）
- `null`・`undefined`（項目なし）・型違い（数値の項目に文字列 `"100"`）
- 小数（`1.5`）、`NaN`、とても大きい数
- 空白だけ、全角スペースだけ、ゼロ幅スペースだけ
- 改行・制御文字・双方向制御文字・単独サロゲートを含む文字列
- 絵文字や結合文字を含む文字列の長さ
- 形式は合っているが実在しない日付、過去の日時、`0000` 年
- 知らない項目、サーバーが決める項目
- 作成後に変えられない項目を編集で送る
- 同じ操作を 2 回・同時に送る（409）
