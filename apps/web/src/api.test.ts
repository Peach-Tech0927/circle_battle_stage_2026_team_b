import { expect, test } from "vitest";
import { failureOf, RateLimitedError, responseError, UnauthorizedError } from "./api";

// 失敗した応答の分け方。401 はログインし直す案内、429 は少し待つ案内に使う

test("状態コードから例外を作り、失敗の種類に分ける", () => {
  expect(responseError(401)).toBeInstanceOf(UnauthorizedError);
  expect(responseError(429)).toBeInstanceOf(RateLimitedError);
  expect(responseError(500)).not.toBeInstanceOf(RateLimitedError);

  expect(failureOf(responseError(401))).toBe("unauthorized");
  expect(failureOf(responseError(429))).toBe("rate_limited");
  expect(failureOf(responseError(500))).toBe("failed");
  expect(failureOf(new TypeError("Failed to fetch"))).toBe("failed");
});
