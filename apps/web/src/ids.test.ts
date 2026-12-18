import { expect, test } from "vitest";
import { isId } from "./ids";

test("API が発行する UUID の形だけを ID として受け付ける", () => {
  expect(isId(crypto.randomUUID())).toBe(true);
  expect(isId("3F2504E0-4F89-41D3-9A0C-0305E82C3301")).toBe(true);
});

test("パスを差し替えられる値や、形の違う値は受け付けない", () => {
  for (const value of [
    "",
    "..",
    "../admin",
    "..%2F..%2Fadmin",
    "%2E%2E",
    "t1",
    `${crypto.randomUUID()}/participants`,
    `${crypto.randomUUID()}?x=1`,
    ` ${crypto.randomUUID()}`,
    "3f2504e0-4f89-41d3-9a0c-0305e82c330",
    "3f2504e0-4f89-41d3-9a0c-0305e82c3301\n",
    "g f2504e0-4f89-41d3-9a0c-0305e82c3301",
  ]) {
    expect(isId(value), value).toBe(false);
  }
});
