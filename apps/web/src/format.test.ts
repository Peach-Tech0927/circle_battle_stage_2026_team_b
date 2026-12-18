import { expect, test } from "vitest";
import {
  displayName,
  formatDateTime,
  formatPoints,
  formatRank,
  formatSignedPoints,
  formatWeekRange,
} from "./format";

test("日時は日本時間で出す（UTC では前の日でも、日本時間の日付になる）", () => {
  expect(formatDateTime("2026-12-18T15:05:00.000Z")).toBe("2026年12月19日 00:05");
  expect(formatDateTime("2026-12-19T09:30:00.000Z")).toBe("2026年12月19日 18:30");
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

test("順位がないときは「—」を出す", () => {
  expect(formatRank(3)).toBe("3位");
  expect(formatRank(null)).toBe("—");
});

test("表示名がない人は、GitHub のユーザー名を出す", () => {
  expect(displayName({ name: "桃 太郎", githubUsername: "momo" })).toBe("桃 太郎");
  expect(displayName({ name: null, githubUsername: "momo" })).toBe("momo");
});
