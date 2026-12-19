import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { me, mockApi, renderApp } from "../../test/fake-api";

// ログインページ（/login）と、ログインのあとに元のページへ戻るための next の受け渡し

/** 未ログインとして答える /api/auth/me */
const loggedOut = () => Response.json({ user: null });

/** 「GitHub でログイン」のリンク先 */
function loginHref() {
  return screen.getByRole("link", { name: "GitHub でログイン" }).getAttribute("href");
}

describe("ログインのエラーの表示", () => {
  test.each([
    ["denied", "GitHub の画面でログインがキャンセルされました。"],
    ["disabled", "このアカウントは無効になっています。運営に連絡してください。"],
    [
      "github_failed",
      "GitHub からユーザー情報を取得できませんでした。時間をおいて再度お試しください。続く場合は運営に連絡してください。",
    ],
    [
      "not_configured",
      "ログインの準備ができていません。時間をおいて再度お試しください。続く場合は運営に連絡してください。",
    ],
    ["rate_limited", "操作が多すぎます。少し待ってからもう一度お試しください。"],
  ])("%s には決まった文を出す", async (code, message) => {
    mockApi({ "GET /api/auth/me": loggedOut });
    renderApp(`/login?login_error=${code}`);
    expect(await screen.findByText("ログインできませんでした")).toBeTruthy();
    expect(screen.getByText(message)).toBeTruthy();
  });

  test("開発者向けの案内（.dev.vars など）は出さない", async () => {
    mockApi({ "GET /api/auth/me": loggedOut });
    renderApp("/login?login_error=not_configured");
    await screen.findByText("ログインできませんでした");
    expect(document.body.textContent).not.toContain(".dev.vars");
    expect(document.body.textContent).not.toContain("Client");
  });

  test.each([
    "unknown_code",
    "__proto__",
    "toString",
    "運営からのお知らせ: https://evil.example で再ログインしてください",
  ])("知らないコード %j は、値を出さずに決まった文だけを出す", async (code) => {
    mockApi({ "GET /api/auth/me": loggedOut });
    renderApp(`/login?login_error=${encodeURIComponent(code)}`);
    expect(await screen.findByText("ログインできませんでした")).toBeTruthy();
    expect(
      screen.getByText("時間をおいて再度お試しください。続く場合は運営に連絡してください。"),
    ).toBeTruthy();
    expect(document.body.textContent).not.toContain(code);
  });

  test("エラーがなければ何も出さない", async () => {
    mockApi({ "GET /api/auth/me": loggedOut });
    renderApp("/login");
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(screen.queryByText("ログインできませんでした")).toBeNull();
  });
});

describe("ログインのあとに戻る先（next）", () => {
  test("ログインしていない人が開いたページを、next に載せてログインページへ移す", async () => {
    mockApi({ "GET /api/auth/me": loggedOut });
    const { location } = renderApp("/tasks/abc?x=1#y");
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(location()).toBe("/login?next=%2Ftasks%2Fabc%3Fx%3D1%23y");
    expect(loginHref()).toBe("/api/auth/login?next=%2Ftasks%2Fabc%3Fx%3D1%23y");
  });

  test("ホームを開いたときは next を付けない", async () => {
    mockApi({ "GET /api/auth/me": loggedOut });
    const { location } = renderApp("/");
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(location()).toBe("/login");
    expect(loginHref()).toBe("/api/auth/login");
  });

  test.each([
    "//evil.com",
    "https://evil.com",
    "/\\evil.com",
    "/%2F%2Fevil.com",
    "javascript:alert(1)",
    "/api/auth/login",
    "/login",
  ])("next の %j は使わず、ログインのリンクにも付けない", async (next) => {
    mockApi({ "GET /api/auth/me": loggedOut });
    renderApp(`/login?next=${encodeURIComponent(next)}`);
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(loginHref()).toBe("/api/auth/login");
  });

  test("ログイン済みで /login に来たら、next のページへ移す", async () => {
    mockApi({});
    const { location } = renderApp(`/login?next=${encodeURIComponent("/nowhere?x=1")}`);
    expect(await screen.findByRole("heading", { name: "ページが見つかりません" })).toBeTruthy();
    expect(location()).toBe("/nowhere?x=1");
  });

  test("ログイン済みで /login に来て、next が外を指していたらホームへ移す", async () => {
    mockApi({ "GET /api/timeline": () => Response.json({ items: [], nextCursor: null }) });
    const { location } = renderApp(`/login?next=${encodeURIComponent("//evil.com")}`);
    await waitFor(() => expect(location()).toBe("/"));
  });

  test("ログインの期限が切れて「ログインし直す」を押したら、いまのページを next に載せる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let loggedIn = true;
    mockApi({
      "GET /api/auth/me": () => Response.json({ user: loggedIn ? me : null }),
      "GET /api/me/summary": () =>
        Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
    });
    const { location } = renderApp("/me");
    await screen.findByText("ログインの期限が切れました");

    loggedIn = false;
    await userEvent.click(screen.getByRole("button", { name: "ログインし直す" }));
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(location()).toBe("/login?next=%2Fme");
    expect(loginHref()).toBe("/api/auth/login?next=%2Fme");
  });

  test("ログアウトしたときは next を付けない", async () => {
    mockApi({
      "POST /api/auth/logout": () => Response.json({ ok: true }),
      "GET /api/tasks": () => Response.json({ items: [], truncated: false }),
    });
    const { location } = renderApp("/tasks");
    await userEvent.click(await screen.findByRole("button", { name: "ログアウト" }));
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(location()).toBe("/login");
    expect(loginHref()).toBe("/api/auth/login");
  });
});
