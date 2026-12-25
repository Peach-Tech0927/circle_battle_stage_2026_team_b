import { APP_NAME } from "@app/shared";
import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { type Handler, callsTo, deferred, me, mockApi, renderApp } from "../test/fake-api";

// ページの出し分け（ログイン状態の確認を待つ WaitForAuth と、運営かどうかを確かめる RequireAdmin）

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

/** ホーム（/）が読む API。中身は MemberHomePage.test.tsx で確かめるので、空の応答を返す */
const homeRoutes = {
  "GET /api/timeline": () => Response.json({ items: [], nextCursor: null }),
  "GET /api/ranking": () =>
    Response.json({
      period: "week",
      weekStart: "2026-12-13T15:00:00.000Z",
      nextWeekStart: "2026-12-20T15:00:00.000Z",
      entries: [],
      truncated: false,
      me: { rank: null, points: 0 },
    }),
};
const loggedInAsAdmin = () => Response.json({ user: { ...me, isAdmin: true } });

test("手元ではまだ運営でなくても、読み直して運営なら、運営の画面を出す。読み直すあいだは読み込み中を出す", async () => {
  const again = deferred<Response>();
  const fetchMock = mockApi({
    "GET /api/auth/me": authInOrder(loggedIn, () => again.promise),
  });
  const { location, navigate } = renderApp("/admin");
  await waitFor(() => expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2));
  expect(screen.getByText("読み込み中…")).toBeTruthy();
  expect(location()).toBe("/admin");
  // 運営だと分かるまでは、ヘッダーもメンバー画面のまま（ナビ・バッジ・ロゴの行き先）
  expect(screen.getByRole("navigation", { name: "メイン" })).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "運営" })).toBeNull();
  expect(screen.queryByText("運営画面")).toBeNull();
  expect(screen.getByRole("link", { name: APP_NAME }).getAttribute("href")).toBe("/");

  await act(async () => again.resolve(loggedInAsAdmin()));
  expect(await screen.findByRole("heading", { level: 1, name: "運営画面" })).toBeTruthy();
  expect(screen.getByRole("navigation", { name: "運営" })).toBeTruthy();
  expect(screen.getByRole("link", { name: APP_NAME }).getAttribute("href")).toBe("/admin");
  // 運営の画面のあいだを移っても、読み直さない
  await act(() => navigate("/admin/no-such-page"));
  expect(
    await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" }),
  ).toBeTruthy();
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2);
});

test.each([
  ["読み直しても運営でない", loggedIn],
  ["読み直しに失敗した", failed],
])("運営の画面を開いて、%sなら、1 回だけ読み直してホームへ送る", async (_label, second) => {
  const fetchMock = mockApi({ ...homeRoutes, "GET /api/auth/me": authInOrder(loggedIn, second) });
  const { location } = renderApp("/admin");
  expect(await screen.findByRole("heading", { level: 1, name: "ホーム" })).toBeTruthy();
  expect(location()).toBe("/");
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2);
});

test("読み直しでログインが切れていたと分かったら、ログインページへ送る", async () => {
  mockApi({ "GET /api/auth/me": authInOrder(loggedIn, () => Response.json({ user: null })) });
  const { location } = renderApp("/admin");
  await waitFor(() => expect(location()).toBe("/login?next=%2Fadmin"));
});

test("運営の人は、読み直さずに運営の画面を出す", async () => {
  const fetchMock = mockApi({ "GET /api/auth/me": authInOrder(loggedInAsAdmin) });
  renderApp("/admin");
  await screen.findByRole("heading", { level: 1, name: "運営画面" });
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(1);
});

test("読み直しの途中でログアウトしたら、あとから届いた古い応答でログイン中に戻らない", async () => {
  const again = deferred<Response>();
  const fetchMock = mockApi({
    "GET /api/auth/me": authInOrder(loggedIn, () => again.promise),
    "POST /api/auth/logout": () => Response.json({ ok: true }),
  });
  const { location } = renderApp("/admin");
  await waitFor(() => expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2));
  await userEvent.click(screen.getByRole("button", { name: "ログアウト" }));
  await waitFor(() => expect(location()).toBe("/login"));

  await act(async () => again.resolve(loggedInAsAdmin()));
  await new Promise((r) => setTimeout(r, 0));
  expect(location()).toBe("/login");
  expect(screen.queryByRole("button", { name: "ログアウト" })).toBeNull();
});
