import { expect, test } from "vitest";
import {
  displayName,
  formatDateTime,
  formatMonthDay,
  formatPoints,
  formatRank,
  formatSignedPoints,
  formatWeekRange,
  pointsSpeech,
} from "./format";

test("日時は日本時間で出す（UTC では前の日でも、日本時間の日付になる）", () => {
  expect(formatDateTime("2026-12-18T15:05:00.000Z")).toBe("2026年12月19日 00:05");
  expect(formatDateTime("2026-12-19T09:30:00.000Z")).toBe("2026年12月19日 18:30");
});

test("月日は日本時間で「12月19日」の形にする（UTC の前の日の 15:00 から、日本時間では次の日）", () => {
  expect(formatMonthDay("2026-12-18T14:59:59.999Z")).toBe("12月18日");
  expect(formatMonthDay("2026-12-18T15:00:00.000Z")).toBe("12月19日");
  expect(formatMonthDay("2027-01-01T00:00:00.000Z")).toBe("1月1日");
});

test("週の期間は、月曜から日曜までを日本時間で出す", () => {
  // 日本時間の 2026-12-14（月）0:00 〜 2026-12-21（月）0:00 の手前
  expect(formatWeekRange("2026-12-13T15:00:00.000Z", "2026-12-20T15:00:00.000Z")).toBe(
    "12月14日（月）〜12月20日（日）",
  );
});

test("ポイントは増減の符号を付けて出せる", () => {
  expect(formatPoints(120)).toBe("120pt");
  expect(formatPoints(-5)).toBe("-5pt");
  expect(formatSignedPoints(10)).toBe("+10pt");
  expect(formatSignedPoints(-10)).toBe("-10pt");
  expect(formatSignedPoints(0)).toBe("0pt");
});

test("ポイントの読み上げの文は、記号を言葉にする", () => {
  expect(pointsSpeech(120)).toBe("120ポイント");
  expect(pointsSpeech(-10)).toBe("マイナス10ポイント");
  expect(pointsSpeech(0)).toBe("0ポイント");
  expect(pointsSpeech(10, true)).toBe("プラス10ポイント");
  expect(pointsSpeech(-10, true)).toBe("マイナス10ポイント");
  expect(pointsSpeech(0, true)).toBe("0ポイント");
});

test("順位がないときは「なし」を出す", () => {
  expect(formatRank(3)).toBe("3位");
  expect(formatRank(null)).toBe("なし");
});

test("表示名がない人は、GitHub のユーザー名を出す", () => {
  expect(displayName({ name: "桃 太郎", githubUsername: "momo" })).toBe("桃 太郎");
  expect(displayName({ name: null, githubUsername: "momo" })).toBe("momo");
});

test("表示名が空・空白だけなら、GitHub のユーザー名を出す。前後の空白は落とす", () => {
  expect(displayName({ name: "", githubUsername: "momo" })).toBe("momo");
  expect(displayName({ name: " \t\u3000 ", githubUsername: "momo" })).toBe("momo");
  expect(displayName({ name: "  桃 太郎  ", githubUsername: "momo" })).toBe("桃 太郎");
});

test("表示名がゼロ幅スペースなど見えない文字だけなら、GitHub のユーザー名を出す", () => {
  // ゼロ幅スペース・ZWJ・BOM・U+034F・ハングルの空白・点字の空白
  for (const name of [
    "\u200b",
    "\u200b \u200d",
    "\ufeff",
    "\u034f",
    "\u3164",
    "\u2800",
    " \u200b\u2800 ",
  ]) {
    expect(displayName({ name, githubUsername: "momo" }), JSON.stringify(name)).toBe("momo");
  }
  // 見える文字が混ざっていれば、そのまま出す
  expect(displayName({ name: "\u200b桃", githubUsername: "momo" })).toBe("\u200b桃");
});

test("文字の向きを変える制御文字は取り除き、それしかなければ GitHub のユーザー名を出す", () => {
  // RLO（U+202E）で後ろの文字を右から左に見せる名前
  expect(displayName({ name: "\u202Eevil\u202C", githubUsername: "momo" })).toBe("evil");
  expect(
    displayName({
      name: "\u202A\u202B\u202C\u202D\u202E\u2066\u2067\u2068\u2069\u200E\u200F\u061C",
      githubUsername: "momo",
    }),
  ).toBe("momo");
  expect(displayName({ name: "桃\u2067太\u2069郎", githubUsername: "momo" })).toBe("桃太郎");
});

test("表示名の制御文字（改行・タブなど）も取り除き、それしかなければ GitHub のユーザー名を出す", () => {
  expect(displayName({ name: "桃\n太\t郎\u0000", githubUsername: "momo" })).toBe("桃太郎");
  expect(displayName({ name: "\u0007\u007f\u0085", githubUsername: "momo" })).toBe("momo");
});
