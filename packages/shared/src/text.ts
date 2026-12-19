import { z } from "./zod";

// タスクのタイトル・説明などの文字列の決まり。index.ts のスキーマと、クイズ（quiz.ts、#75）の問題文・選択肢で同じものを使う。
// index.ts と quiz.ts の両方から import するので、どちらにも依存しないこのファイルに分けている（index.ts に置くと循環する）

/** 単独サロゲート。u フラグ付きなら、ペアになったサロゲート（絵文字など）には当たらない */
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;

/**
 * 1 行の項目（タイトル）に使えない文字。C0・DEL・C1 の制御文字（改行・タブも含む）、
 * 双方向制御文字（表示の向きを変えて、ほかの部分を偽って見せられる）、行区切り・段落区切り。
 * \p{Cf} を丸ごと断らないのは、絵文字に使う ZWJ（U+200D）が Cf だから
 */
const FORBIDDEN_SINGLE_LINE =
  // oxlint-disable-next-line no-control-regex -- 制御文字を断るのが目的
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/u;

/** 複数行の項目（説明）に使えない文字。FORBIDDEN_SINGLE_LINE から改行（\n）とタブ（\t）を除いたもの */
const FORBIDDEN_MULTI_LINE =
  // oxlint-disable-next-line no-control-regex -- 制御文字を断るのが目的
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/u;

/**
 * 見えない文字だけの値（空も含む）。空白、書式文字（\p{Cf}: ゼロ幅スペース U+200B・ZWJ・BOM など）、
 * 表示しなくてよい文字（\p{Default_Ignorable_Code_Point}: 異体字セレクタ、U+034F、ハングルの空白文字など）、
 * 点字の空白（U+2800）だけでできていれば当たる。
 * trim() は U+200B を取らないので、trim のあとにこれで確かめる
 */
const INVISIBLE_ONLY = /^[\s\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]*$/u;

/** 見えない文字だけの値（空も含む）か。タイトル・説明の検証と、画面の表示名（displayName）で使う */
export function isInvisibleOnly(value: string): boolean {
  return INVISIBLE_ONLY.test(value);
}

/** 表示名から取り除く文字。タイトルに使えない文字（FORBIDDEN_SINGLE_LINE）と同じ集まりで、全部を置き換えるため g を付ける */
const PROFILE_NAME_STRIP = new RegExp(FORBIDDEN_SINGLE_LINE.source, "gu");
/** 単独サロゲート（LONE_SURROGATE）をすべて取り除くため、g を付けたもの。u があるので、ペアになった絵文字には当たらない */
const LONE_SURROGATES = new RegExp(LONE_SURROGATE.source, "gu");

/**
 * GitHub の表示名（Name 欄）を、保存・表示してよい形に整える。整えた結果がなければ null。
 * 制御文字（改行・タブも含む）と双方向制御文字（隣に並ぶ文の見え方まで入れ替えられる）、
 * 単独サロゲート（D1 に入れると U+FFFD に化ける）を取り除き、前後の空白を取る。
 * 空や見えない文字だけ（isInvisibleOnly）になったら null にする（画面ではユーザー名を出す）。
 * ログインで保存するとき（apps/api/src/auth/routes.ts）と、画面の displayName（整える前に保存された名前のため）で使う
 */
export function sanitizeProfileName(name: string | null | undefined): string | null {
  if (typeof name !== "string") return null;
  const cleaned = name.replace(PROFILE_NAME_STRIP, "").replace(LONE_SURROGATES, "").trim();
  return isInvisibleOnly(cleaned) ? null : cleaned;
}

/** 説明の改行を \n にそろえる（Windows の \r\n、古い Mac の \r） */
export const normalizeNewlines = (value: string) => value.replace(/\r\n?/g, "\n");

/**
 * タイトル・説明を、保存するときと同じ形に整えてから数えた文字数（コードポイント数）。
 * 画面の「残り◯文字」に使い、スキーマの上限と同じ数を出す（maxLength や .length は UTF-16 で数えるので使わない）
 */
export function taskTextLength(value: string): number {
  return [...normalizeNewlines(value).trim().normalize("NFC")].length;
}

/**
 * タイトル・説明の値（整えたあと）の問題を 1 つ返す。問題がなければ undefined。
 * 確かめる順番は 単独サロゲート → 改行（タイトルだけ） → 使えない文字 → 見えない文字だけ → 文字数 で、最初に見つかったものだけを返す。
 * invisibleMessage は見えない文字だけのときの文。任意の項目（非承認の理由）では「入力してください」がそぐわないので差し替える
 */
export function taskTextProblem(
  value: string,
  label: string,
  max: number,
  multiLine: boolean,
  invisibleMessage = `${label}を入力してください`,
) {
  if (LONE_SURROGATE.test(value)) return `${label}に使えない文字が含まれています`;
  if (!multiLine && /[\r\n]/.test(value)) return `${label}に改行は使えません`;
  if ((multiLine ? FORBIDDEN_MULTI_LINE : FORBIDDEN_SINGLE_LINE).test(value)) {
    return `${label}に使えない文字が含まれています`;
  }
  if (isInvisibleOnly(value)) return invisibleMessage;
  // コードポイントで数える（DB の length() と同じ）
  if ([...value].length > max) return `${label}は${max}文字以内にしてください`;
  return undefined;
}

/**
 * タイトル・説明の文字列のスキーマ。（説明だけ）改行をそろえる → 前後の空白を取る → NFC の順に整えてから、taskTextProblem で確かめる。
 * 単独サロゲートは trim・NFC で変わらないので、整えたあとに確かめても結果は同じ。
 * NFC は互換漢字（U+F900 台の「神」U+FA19 など）を標準の字（U+795E）に変えて保存する。
 * 異体字セレクタ付きの字はそのまま残る。人名など字形を変えてはいけない欄に使い回すときは考え直す。
 * 1 項目にエラーが 2 件出ないよう、確かめるのは 1 か所にまとめている
 * （refine の abort で止めると、createTaskSchema の superRefine（成長タスクの定員・締め切り）まで止まるため）
 */
export function taskText(label: string, max: number, multiLine: boolean) {
  const base = z.string(`${label}を入力してください`);
  return (multiLine ? base.overwrite(normalizeNewlines) : base)
    .trim()
    .normalize("NFC")
    .superRefine((value, ctx) => {
      const message = taskTextProblem(value, label, max, multiLine);
      if (message) ctx.addIssue({ code: "custom", message });
    });
}
