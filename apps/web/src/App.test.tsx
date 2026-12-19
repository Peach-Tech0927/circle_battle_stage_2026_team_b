import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { type Handler, deferred, me, mockApi, renderApp } from "../test/fake-api";

// ページの出し分けの外側（ログイン状態の確認を待つ WaitForAuth）

/** /api/auth/me の応答を、呼ばれた順に返す。関数を渡すと、その応答を返すまで止めておける */
function authInOrder(...responses: (() => Response | Promise<Response>)[]): Handler {
  return () => {
    const next = responses.shift();
    if (!next) throw new Error("用意した数より多く呼ばれました: GET /api/auth/me");
    return next();
  };
}
const failed = () => new Response(null, { status: 500 });
const loggedIn = () => Response.json({ user: me });

test("ログイン状態を確認できなかった画面にも h1 を置く（見た目には出さない）", async () => {
  mockApi({ "GET /api/auth/me": failed });
  renderApp("/");
  expect(
    await screen.findByRole("heading", { level: 1, name: "ログインを確認できませんでした" }),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "もう一度確認する" })).toBeTruthy();
});

test("最初にページを開いたときは、フォーカスを動かさない", async () => {
  mockApi({ "GET /api/auth/me": loggedIn });
  renderApp("/no-such-page");
  await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" });
  expect(document.activeElement).toBe(document.body);
});

test("「もう一度確認する」で確かめ直せたら、出てきたページの h1 へフォーカスを移す", async () => {
  const again = deferred<Response>();
  mockApi({ "GET /api/auth/me": authInOrder(failed, () => again.promise) });
  renderApp("/no-such-page");

  await userEvent.click(await screen.findByRole("button", { name: "もう一度確認する" }));
  // 確かめ直すあいだは、押したボタンごと読み込み中に替わる
  expect(screen.queryByRole("button", { name: "もう一度確認する" })).toBeNull();
  await act(async () => again.resolve(loggedIn()));

  const heading = await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" });
  expect(document.activeElement).toBe(heading);
});

test("確かめ直しにもう一度失敗したら、失敗の画面の h1 へフォーカスを移す", async () => {
  mockApi({ "GET /api/auth/me": authInOrder(failed, failed) });
  renderApp("/no-such-page");

  await userEvent.click(await screen.findByRole("button", { name: "もう一度確認する" }));
  const heading = await screen.findByRole("heading", {
    level: 1,
    name: "ログインを確認できませんでした",
  });
  await screen.findByRole("button", { name: "もう一度確認する" });
  expect(document.activeElement).toBe(heading);
});

test("確かめ直すあいだに別の場所へフォーカスを移していたら、そこから動かさない", async () => {
  const again = deferred<Response>();
  mockApi({ "GET /api/auth/me": authInOrder(failed, () => again.promise) });
  renderApp("/no-such-page");

  await userEvent.click(await screen.findByRole("button", { name: "もう一度確認する" }));
  // ヘッダーは確かめ直すあいだも出ている
  const skip = screen.getByRole("link", { name: "本文へ移動" });
  skip.focus();
  await act(async () => again.resolve(loggedIn()));

  await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" });
  expect(document.activeElement).toBe(skip);
});
