import { describe, expect, test } from "vitest";
import { adminIds } from "../src/auth/routes";

// ADMIN_GITHUB_IDS（運営にする人の GitHub の数値 ID、カンマ区切り）の読み方

describe("adminIds", () => {
  test("カンマ区切りの数字を読む。前後の空白は無視する", () => {
    expect([...adminIds("123, 456 ,789")]).toEqual([123, 456, 789]);
  });

  test("未設定・空なら、だれも運営にしない", () => {
    expect(adminIds(undefined).size).toBe(0);
    expect(adminIds("").size).toBe(0);
    expect(adminIds(" , ,").size).toBe(0);
  });

  // Number() だと数として読めてしまう値も、半角の数字だけでなければ採らない
  test.each([
    ["指数表記", "1e3"],
    ["16 進数", "0x10"],
    ["小数", "1.0"],
    ["マイナス", "-1"],
    ["プラス記号付き", "+1"],
    ["0", "0"],
    ["全角数字", "１２３"],
    ["途中に空白", "1 2"],
    ["桁が多すぎて正確に表せない", "12345678901234567890"],
  ])("%s（%s）は採らない", (_label, value) => {
    expect(adminIds(value).size).toBe(0);
  });

  test("おかしな値が混ざっていても、正しい値は採る", () => {
    expect([...adminIds("1e3, 42, 0x10")]).toEqual([42]);
  });
});
