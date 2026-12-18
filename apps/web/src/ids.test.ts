import { expect, test } from "vitest";
import { isId } from "./ids";

test("API が発行する UUID と、テスト用のデータの ID を受け付ける", () => {
  expect(isId(crypto.randomUUID())).toBe(true);
  expect(isId("3F2504E0-4F89-41D3-9A0C-0305E82C3301")).toBe(true);
  expect(isId("test-member-1")).toBe(true);
  expect(isId("exp_member_a")).toBe(true);
  expect(isId("a".repeat(64))).toBe(true);
});

test("パスを差し替えられる値や、使えない文字を含む値は受け付けない", () => {
  for (const value of [
    "",
    ".",
    "..",
    "../admin",
    "..%2F..%2Fadmin",
    "%2E%2E",
    "a/b",
    "a\\b",
    "a%20b",
    "a b",
    " a",
    "a\n",
    "a\t",
    "a?x=1",
    "a#x",
    "a.b",
    "あ",
    "a".repeat(65),
  ]) {
    expect(isId(value), JSON.stringify(value)).toBe(false);
  }
});
