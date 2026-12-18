# 文字列の項目の確かめ方（Unicode）

SKILL.md の「文字列」の詳しい版。タイトル・名前・説明のような自由入力の項目を足す・直すときに読む。
ここの正規表現と zod の書き方は、このリポジトリの zod 4.6 と Node で動きを確かめてある。
タスクのタイトル・説明の決まりは、すでに `packages/shared/src/index.ts` の `taskText` にある（下の 3 節）。新しい項目は、まずそれを使えないか考え、使えないときだけ同じファイルに足して API と画面の両方から使う。

## 目次

1. まず決めること
2. 正規表現（ES2022 の範囲で書く）
3. 既存の `taskText` の形
4. 何を 1 文字と数えるか
5. 表示するときの注意

## 1. まず決めること

項目ごとに次を決めてから書く。決まっていなければ、仕様として相談する。右の 2 列はタスクのタイトル・説明で決めた値。

| 決めること           | タイトル・名前（1 行）                    | 説明（複数行）                                     |
| -------------------- | ----------------------------------------- | -------------------------------------------------- |
| 前後の空白を取るか   | 取る                                      | 取る                                               |
| 改行・タブ           | 断る                                      | `\n` と `\t` だけ許す（`\r\n` は `\n` にそろえる） |
| 制御文字             | 断る                                      | `\n` `\t` 以外は断る                               |
| 双方向制御文字       | 断る                                      | 断る                                               |
| 見えない文字だけの値 | 断る                                      | 断る                                               |
| 単独サロゲート       | 断る                                      | 断る                                               |
| 正規化               | NFC                                       | NFC                                                |
| 長さの数え方         | コードポイント（DB の `length()` と同じ） | 同じ                                               |

人名のように字形を変えてはいけない項目では、NFC が互換漢字（U+F900 台の「神」U+FA19 など）を標準の字（U+795E）に変えることを考える。異体字セレクタ付きの字はそのまま残る。

## 2. 正規表現（ES2022 の範囲で書く）

どの tsconfig も `lib: ["ES2022"]` なので、次は**型チェックで落ちる**。lib を上げるのは設定の変更なので、勝手にしない。

- `String.prototype.isWellFormed()`（ES2024）→ 代わりに `/[\uD800-\uDFFF]/u` か `/\p{Cs}/u`
- 正規表現の `v` フラグ（`/[\p{Cc}--[\n\t]]/v` のような集合の引き算）→ 代わりに範囲を並べる

`u` フラグと `\p{…}`（ES2018）、`Intl.Segmenter`（ES2022）は使える。

`packages/shared/src/index.ts` にある正規表現（どれも export していない）:

| 名前                    | 当たるもの                                                                                                                                                                              |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LONE_SURROGATE`        | 単独サロゲート（`/[\uD800-\uDFFF]/u`。`u` フラグ付きなら、ペアになったサロゲートには当たらない）                                                                                        |
| `FORBIDDEN_SINGLE_LINE` | C0・DEL・C1 の制御文字（改行・タブを含む）、双方向制御文字（U+061C、U+200E、U+200F、U+202A〜202E、U+2066〜2069）、行区切り・段落区切り（U+2028、U+2029）                                |
| `FORBIDDEN_MULTI_LINE`  | `FORBIDDEN_SINGLE_LINE` から `\n` と `\t` を除いたもの                                                                                                                                  |
| `INVISIBLE_ONLY`        | 見えない文字だけ（空も含む）。空白、書式文字 `\p{Cf}`（U+200B・ZWJ・BOM など）、`\p{Default_Ignorable_Code_Point}`（異体字セレクタ、U+034F、ハングルの空白文字など）、点字の空白 U+2800 |

`INVISIBLE_ONLY` は `isInvisibleOnly(value)` として export してあり、画面の `displayName` も使う。見えない文字の判定が要るときは、新しく正規表現を書かずにこれを使う。

- `\p{Cf}` を「含んでいたら断る」にしない。絵文字に使う ZWJ（U+200D）が `Cf` だから。ZWJ と異体字セレクタは「それだけでできていたら断る」に使う。
- oxlint の `no-control-regex` に当たるときは、既存の正規表現と同じく、理由を書いた `// oxlint-disable-next-line no-control-regex -- …` を付ける。

## 3. 既存の `taskText` の形

`packages/shared/src/index.ts` の `taskText(label, max, multiLine)`（export していない）が、タイトル・説明のスキーマを作る。要点は次のとおり。

```ts
function taskText(label: string, max: number, multiLine: boolean) {
  const base = z.string(`${label}を入力してください`);
  return (multiLine ? base.overwrite(normalizeNewlines) : base)
    .trim()
    .normalize("NFC")
    .superRefine((value, ctx) => {
      const message = taskTextProblem(value, label, max, multiLine);
      if (message) ctx.addIssue({ code: "custom", message });
    });
}
```

- **整える順**: （説明だけ）改行を `\n` にそろえる → `trim()` → NFC。長さや中身は、整えたあとの値（保存される値）で確かめる。整える前に数えると、保存される値と数がずれる。
- **確かめる順**（`taskTextProblem`）: 単独サロゲート → 改行（1 行の項目だけ。「改行は使えません」）→ 使えない文字 → 見えない文字だけ（「入力してください」）→ コードポイントの文字数。最初に見つかった 1 つだけを返す。
- **`refine` を並べず、1 つの `superRefine` にまとめている。** 並べると 1 つの値にエラーが 2 件出る。`abort` で止めると、`createTaskSchema` の `superRefine`（成長タスクの定員・締め切り）まで止まる。新しい項目でも、この形にそろえる。
- `overwrite`・`trim`・`normalize` は値を書き換えるが、型は `string` のまま（`transform` と違い、`.shape` や `omit` を壊さない）。
- 画面の「残り◯文字」は `taskTextLength(value)`（export してある）で、同じ順に整えてから数える。
- 決まりを変えたら、`packages/shared/src/index.test.ts` に境界のテストを足し、DB の CHECK（`length() between 1 and 50`）と上限がずれていないか確かめる。
- すでに保存済みの値が新しい決まりに合わないことがある。編集のスキーマを厳しくすると、その行が直せなくなる（保存しようとして断られる）。必要なら、データを直すか、編集では古い値をそのまま通す扱いを相談する。

## 4. 何を 1 文字と数えるか

| 数え方                            | `"👨‍👩‍👧"` の長さ | どこで使われるか                                    |
| --------------------------------- | ------------- | --------------------------------------------------- |
| UTF-16 の単位（`.length`）        | 8             | JavaScript の `string.length`、HTML の `maxLength`  |
| コードポイント（`[...v].length`） | 5             | zod 4 の `.min()` / `.max()`、SQLite の `length()`  |
| 見た目の 1 文字（書記素）         | 1             | `Intl.Segmenter("ja", { granularity: "grapheme" })` |

- API と DB はコードポイントでそろっているので、上限はコードポイントで決める。
- 画面の文字数の表示もコードポイントで数え、スキーマと同じ数を出す（タスクなら `taskTextLength`）。`value.length` や `maxLength` を使うと、絵文字で数がずれる。
- 結合文字（`e` + `U+0301`）は NFC で 1 コードポイントになるが、ZWJ の絵文字や国旗は正規化しても複数のまま。「見た目より多く数える」ことは仕様として受け入れるか、画面で注意書きを出す。

## 5. 表示するときの注意

- 受け取った文字列を画面に出すとき、React の `{value}` はエスケープされるので、HTML として解釈されない。`dangerouslySetInnerHTML` は使わない。
- 外部（Discord など）に出すときは、その先の書式（Markdown、メンション、リンク）を無害化する。見本は `sanitizeForDiscord`。
- 表示名のように「無いときは別の値」にする所は、`??` ではなく、整えてから空・見えない文字だけかで分ける。画面は `apps/web/src/format.ts` の `displayName`（向きの制御文字を除き、`trim()` し、`isInvisibleOnly` で判定）を通す。`??` は空文字を拾わない。
- 長い英数字の連続（URL、ID）は折り返されないので、表示側で折り返しを指定する（`break-all` など）。
