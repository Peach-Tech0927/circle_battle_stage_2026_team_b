import { screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { me, mockApi, renderApp } from "../../test/fake-api";

// 見つからないページ。運営画面の中なら運営画面のホームへ、それ以外はメンバー画面のホームへ戻す

test("メンバー画面で見つからなければ、ホームへ戻るリンクを出す", async () => {
  mockApi({});
  renderApp("/no-such-page");
  expect(
    await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "ホームへ戻る" }).getAttribute("href")).toBe("/");
});

test("運営画面の中で見つからなければ、運営画面のホームへ戻るリンクを出す", async () => {
  mockApi({ "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }) });
  renderApp("/admin/no-such-page");
  expect(
    await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "運営画面のホームへ戻る" }).getAttribute("href")).toBe(
    "/admin",
  );
  expect(screen.queryByRole("link", { name: "ホームへ戻る" })).toBeNull();
});
