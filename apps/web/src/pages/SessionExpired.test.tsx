import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, me, mockApi, publicUser, renderApp } from "../../test/fake-api";

// ログインのあとにセッションが切れ、API が 401 を返したときの扱い。
// 「少し待ってやり直す」では直らないので、ログインし直す案内を出し、押すとログインページへ移る。

const unauthorized = () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 });

/** 最初はログイン中、ログイン状態を確かめ直すと未ログイン、と答える /api/auth/me */
function authMe() {
  let loggedIn = true;
  return {
    handler: () => Response.json({ user: loggedIn ? me : null }),
    expire: () => (loggedIn = false),
  };
}

test("最初の読み込みで 401 なら、ログインし直す案内を出し、押すとログインページへ移る", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const auth = authMe();
  const fetchMock = mockApi({
    "GET /api/auth/me": auth.handler,
    "GET /api/me/summary": unauthorized,
  });
  renderApp("/me");

  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  // 通信エラーのときの「もう一度読み込む」は出さない
  expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();

  auth.expire();
  await userEvent.click(screen.getByRole("button", { name: "ログインし直す" }));
  expect(await screen.findByRole("heading", { name: "ログイン", level: 1 })).toBeTruthy();
  // ログイン状態を確かめ直している（最初の確認と、押したあとの確認の 2 回）
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2);
});

test("「もっと見る」で 401 なら、ボタンの代わりにログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const auth = authMe();
  mockApi({
    "GET /api/auth/me": auth.handler,
    "GET /api/timeline": (url) =>
      url.searchParams.has("cursor")
        ? unauthorized()
        : Response.json({
            items: [
              {
                id: "1",
                user: publicUser("a", "あおい"),
                reason: "task",
                taskId: "t1",
                taskTitle: "README を書く",
                points: 10,
                createdAt: "2026-12-19T09:30:00.000Z",
              },
            ],
            nextCursor: "cursor-1",
          }),
  });
  renderApp("/");

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
  // 押した「もっと見る」が消えるので、フォーカスは body に落とさず案内の囲みへ移す
  const relogin = screen.getByRole("button", { name: "ログインし直す" });
  await waitFor(() => {
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.contains(relogin)).toBe(true);
  });
  // フォーカスを移す囲みは、名前と説明で読ませる。中に live region を重ねない（通知とフォーカスで二重に読まれないように）
  const box = document.activeElement;
  expect(box?.getAttribute("role")).toBe("group");
  expect(document.getElementById(box?.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(
    "ログインの期限が切れました",
  );
  expect(document.getElementById(box?.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "ログインし直してください。",
  );
  expect(box?.querySelector('[role="alert"], [role="status"]')).toBeNull();
  expect(screen.queryByText("続きを読み込めませんでした")).toBeNull();

  auth.expire();
  await userEvent.click(screen.getByRole("button", { name: "ログインし直す" }));
  expect(await screen.findByRole("heading", { name: "ログイン", level: 1 })).toBeTruthy();
});

test("ホームのみんなの獲得の読み込みで 401 なら、やり直しではなく、ログインし直すボタンを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const auth = authMe();
  mockApi({
    "GET /api/auth/me": auth.handler,
    "GET /api/timeline": unauthorized,
    "GET /api/ranking": unauthorized,
  });
  renderApp("/");

  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  // 横の今週のランキングは短い文だけを出し、案内はみんなの獲得の 1 つにまとめる
  expect(await screen.findByText("ランキングを読み込めませんでした。")).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "ログインし直す" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();

  auth.expire();
  await userEvent.click(screen.getByRole("button", { name: "ログインし直す" }));
  expect(await screen.findByRole("heading", { name: "ログイン", level: 1 })).toBeTruthy();
});

test("運営画面の一覧で 401 なら、ログインし直す案内から抜け出してログインページへ移れる", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let loggedIn = true;
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: loggedIn ? { ...me, isAdmin: true } : null }),
    "GET /api/admin/submissions": unauthorized,
    "GET /api/admin/recent-grants": unauthorized,
  });
  renderApp("/admin/submissions");

  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();

  loggedIn = false;
  await userEvent.click(screen.getByRole("button", { name: "ログインし直す" }));
  expect(await screen.findByRole("heading", { name: "ログイン", level: 1 })).toBeTruthy();
});
