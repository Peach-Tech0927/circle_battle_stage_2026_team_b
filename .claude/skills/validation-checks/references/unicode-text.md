# 文字列の項目の確かめ方（Unicode）

SKILL.md の「文字列」の詳しい版。タイトル・名前・説明のような自由入力の項目を足す・直すときに読む。
ここの正規表現と zod の書き方は、このリポジトリの zod 4.6 と Node で動きを確かめてある。
使う前に、同じ役目の正規表現や関数が `packages/shared/src/index.ts` にすでにないか確かめる。あればそれを使い、無ければそこに足して API と画面の両方から使う。

## 目次

1. まず決めること
2. 正規表現（ES2022 の範囲で書く）
3. zod のスキーマの例
4. 何を 1 文字と数えるか
5. 表示するときの注意

## 1. まず決めること

項目ごとに次を決めてから書く。決まっていなければ、仕様として相談する。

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

## 2. 正規表現（ES2022 の範囲で書く）

どの tsconfig も `lib: ["ES2022"]` なので、次は**型チェックで落ちる**。lib を上げるのは設定の変更なので、勝手にしない。

- `String.prototype.isWellFormed()`（ES2024）→ 代わりに `/\p{Cs}/u`
- 正規表現の `v` フラグ（`/[\p{Cc}--[\n\t]]/v` のような集合の引き算）→ 代わりに範囲を並べる

`u` フラグと `\p{…}`（ES2018）、`Intl.Segmenter`（ES2022）は使える。

```ts
/** 単独サロゲート。u フラグ付きなら、ペアになったサロゲート（絵文字など）には当たらない */
const LONE_SURROGATE = /\p{Cs}/u;

/** 制御文字すべて（C0・DEL・C1）。1 行の項目に使う。改行とタブも含む */
const CONTROL = /\p{Cc}/u;

/** 改行（\n）とタブ（\t）以外の制御文字。複数行の項目に使う。\r も断るので、先に \r\n を \n にそろえる */
const CONTROL_EXCEPT_NEWLINE_TAB = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u;

/** 双方向制御文字（表示の向きを変える）。apps/api/src/discord/notify.ts の sanitizeForDiscord が消しているものと同じ */
const BIDI_CONTROL = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/**
 * 見えない文字だけの値。空白、書式文字（\p{Cf}: ゼロ幅スペース U+200B、ZWJ、BOM など）、
 * ハングルの空白文字（U+115F、U+1160、U+3164、U+FFA0）だけでできていれば当たる
 */
const INVISIBLE_ONLY = /^[\s\p{Cf}\u115f\u1160\u3164\uffa0]*$/u;
```

oxlint の `no-control-regex` に当たるときは、`sanitizeForDiscord` と同じく、理由を書いた `// oxlint-disable-next-line no-control-regex -- …` を付ける。

ZWJ（U+200D）と異体字セレクタは絵文字に使うので、「含んでいたら断る」にはしない。「それだけでできていたら断る」に使う。

## 3. zod のスキーマの例

```ts
/** 1 行の文字列の項目。label は「タイトル」など、エラー文に入れる名前 */
function singleLineText(label: string, max: number) {
  return z
    .string(`${label}を入力してください`)
    .normalize("NFC")
    .trim()
    .min(1, `${label}を入力してください`)
    .max(max, `${label}は${max}文字以内にしてください`)
    .refine((v) => !LONE_SURROGATE.test(v), `${label}に使えない文字が含まれています`)
    .refine((v) => !CONTROL.test(v), `${label}に改行や制御文字は使えません`)
    .refine((v) => !BIDI_CONTROL.test(v), `${label}に使えない文字が含まれています`)
    .refine((v) => !INVISIBLE_ONLY.test(v), `${label}を入力してください`);
}

/** 複数行の文字列の項目 */
function multiLineText(label: string, max: number) {
  return z
    .string(`${label}を入力してください`)
    .overwrite((v) => v.replace(/\r\n?/g, "\n"))
    .normalize("NFC")
    .trim()
    .min(1, `${label}を入力してください`)
    .max(max, `${label}は${max}文字以内にしてください`)
    .refine((v) => !LONE_SURROGATE.test(v), `${label}に使えない文字が含まれています`)
    .refine((v) => !CONTROL_EXCEPT_NEWLINE_TAB.test(v), `${label}に使えない文字が含まれています`)
    .refine((v) => !BIDI_CONTROL.test(v), `${label}に使えない文字が含まれています`)
    .refine((v) => !INVISIBLE_ONLY.test(v), `${label}を入力してください`);
}
```

- 順番に意味がある。`normalize` → `trim` → 長さ → 中身の検査。正規化や trim の前に長さを数えると、保存される値と数がずれる。
- `normalize`・`trim`・`overwrite` は値を書き換えるが、型は `string` のまま（`transform` と違い、`.shape` や `omit` を壊さない）。
- 既存の `taskFieldsSchema` の `title`・`description` を置き換えるときは、`packages/shared/src/index.test.ts` に境界のテストを足し、DB の CHECK（`length() between 1 and 50`）と上限がずれていないか確かめる。
- すでに保存済みの値が新しい決まりに合わないことがある。編集のスキーマを厳しくすると、その行が直せなくなる（保存しようとして断られる）。必要なら、データを直すか、編集では古い値をそのまま通す扱いを相談する。

## 4. 何を 1 文字と数えるか

| 数え方                            | `"👨‍👩‍👧"` の長さ | どこで使われるか                                    |
| --------------------------------- | ------------- | --------------------------------------------------- |
| UTF-16 の単位（`.length`）        | 8             | JavaScript の `string.length`、HTML の `maxLength`  |
| コードポイント（`[...v].length`） | 5             | zod 4 の `.min()` / `.max()`、SQLite の `length()`  |
| 見た目の 1 文字（書記素）         | 1             | `Intl.Segmenter("ja", { granularity: "grapheme" })` |

- API と DB はコードポイントでそろっているので、上限はコードポイントで決める。
- 画面の文字数の表示も `[...value].length` で数え、スキーマと同じ数を出す。`value.length` や `maxLength` を使うと、絵文字で数がずれる。
- 結合文字（`e` + `U+0301`）は NFC で 1 コードポイントになるが、ZWJ の絵文字や国旗は正規化しても複数のまま。「見た目より多く数える」ことは仕様として受け入れるか、画面で注意書きを出す。

## 5. 表示するときの注意

- 受け取った文字列を画面に出すとき、React の `{value}` はエスケープされるので、HTML として解釈されない。`dangerouslySetInnerHTML` は使わない。
- 外部（Discord など）に出すときは、その先の書式（Markdown、メンション、リンク）を無害化する。見本は `sanitizeForDiscord`。
- 表示名のように「無いときは別の値」にする所は、`??` ではなく `trim()` して空かどうかで分ける（`displayName` in `apps/api/src/discord/notify.ts`）。`??` は空文字を拾わない。
- 長い英数字の連続（URL、ID）は折り返されないので、表示側で折り返しを指定する（`break-all` など）。
