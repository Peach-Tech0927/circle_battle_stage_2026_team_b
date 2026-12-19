import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { mockApi, renderApp } from "../test/fake-api";

// ページの出し分けの外側（ログイン状態の確認を待つ WaitForAuth）

test("ログイン状態を確認できなかった画面にも h1 を置く（見た目には出さない）", async () => {
  mockApi({ "GET /api/auth/me": () => new Response(null, { status: 500 }) });
  renderApp("/");
  expect(
    await screen.findByRole("heading", {
      level: 1,
      name: "ログインを確認できませんでした",
    }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "もう一度確認する" })).toBeTruthy();
});
