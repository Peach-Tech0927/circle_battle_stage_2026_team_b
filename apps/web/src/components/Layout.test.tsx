import { APP_NAME } from "@app/shared";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { deferred, me, mockApi, renderApp } from "../../test/fake-api";

// 全ページ共通の枠（ヘッダーのナビなど）

const admin = { ...me, isAdmin: true };

/** 運営画面のページが読む API。中身は各ページのテストで確かめるので、空の応答を返す */
const adminRoutes = {
  "GET /api/auth/me": () => Response.json({ user: admin }),
  "GET /api/admin/submissions": () => Response.json({ items: [] }),
  "GET /api/admin/recent-grants": () => Response.json({ items: [] }),
  "GET /api/admin/members": () => Response.json({ items: [] }),
  "GET /api/admin/devices": () => Response.json({ items: [] }),
  "GET /api/admin/encounters": () =>
    Response.json({ items: [], nextCursor: null, pendingCount: 0 }),
  "GET /api/tasks": () => Response.json({ items: [], truncated: false }),
};

/** ランキングのページが読む API */
const rankingRoutes = {
  "GET /api/ranking": () =>
    Response.json({
      period: "week",
      weekStart: "2026-12-13T15:00:00.000Z",
      nextWeekStart: "2026-12-20T15:00:00.000Z",
      entries: [],
      truncated: false,
      me: { rank: null, points: 0 },
    }),
  "GET /api/ranking/rising": () =>
    Response.json({
      weekStart: "2026-12-13T15:00:00.000Z",
      nextWeekStart: "2026-12-20T15:00:00.000Z",
      entries: [],
    }),
};

/** ホーム（/）が読む API（みんなの獲得は空、今週のランキングは rankingRoutes から） */
const homeRoutes = {
  ...rankingRoutes,
  "GET /api/timeline": () => Response.json({ items: [], nextCursor: null }),
};

/** ヘッダーのロゴ（アプリ名を名前にしたリンク）の行き先 */
function logoHref() {
  return screen.getByRole("link", { name: APP_NAME }).getAttribute("href");
}

/** 運営のナビで、いまのページ（aria-current="page"）になっているリンクの名前 */
function currentAdminLinks() {
  const nav = screen.getByRole("navigation", { name: "運営" });
  return within(nav)
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);
}

test("運営画面では、メンバー用のナビの代わりに運営のナビを出す", async () => {
  mockApi(adminRoutes);
  renderApp("/admin");

  const nav = await screen.findByRole("navigation", { name: "運営" });
  expect(
    within(nav)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["ホーム", "/admin"],
    ["承認待ち", "/admin/submissions"],
    ["タスク", "/admin/tasks"],
    ["メンバー", "/admin/members"],
    ["デバイス", "/admin/devices"],
    ["出会い", "/admin/encounters"],
  ]);
  expect(screen.queryByRole("navigation", { name: "メイン" })).toBeNull();
});

test.each([
  ["/admin", "ホーム"],
  ["/admin/submissions", "承認待ち"],
  ["/admin/tasks", "タスク"],
  ["/admin/tasks/new", "タスク"],
  ["/admin/members", "メンバー"],
  ["/admin/devices", "デバイス"],
  ["/admin/encounters", "出会い"],
])("運営のナビの現在地: %s では「%s」", async (path, current) => {
  mockApi(adminRoutes);
  renderApp(path);
  await screen.findByRole("navigation", { name: "運営" });
  expect(currentAdminLinks()).toEqual([current]);
});

test("参加者の画面も、運営のナビでは「タスク」にいるものとする", async () => {
  mockApi({
    ...adminRoutes,
    "GET /api/admin/tasks/00000000-0000-4000-8000-0000000000a1/participants": () =>
      new Response(null, { status: 404 }),
  });
  renderApp("/admin/tasks/00000000-0000-4000-8000-0000000000a1/participants");
  await screen.findByRole("navigation", { name: "運営" });
  expect(currentAdminLinks()).toEqual(["タスク"]);
});

test("メンバー画面では、メンバー用のナビを出し、運営のナビは出さない", async () => {
  mockApi(rankingRoutes);
  renderApp("/ranking");
  expect(await screen.findByRole("navigation", { name: "メイン" })).toBeTruthy();
  expect(screen.queryByRole("navigation", { name: "運営" })).toBeNull();
});

test.each([
  ["/admin", "運営画面"],
  ["/admin/tasks", "タスク"],
  ["/admin/no-such-page", "ページが見つかりません"],
])("運営画面（%s）では、ロゴは運営のホーム（/admin）へ移る", async (path, heading) => {
  mockApi(adminRoutes);
  renderApp(path);
  await screen.findByRole("heading", { level: 1, name: heading });
  expect(logoHref()).toBe("/admin");
});

test.each([
  ["/", "ホーム"],
  ["/tasks", "タスク"],
])(
  "運営の人でも、メンバー画面（%s）では、ロゴはメンバー画面のホーム（/）へ移る",
  async (path, heading) => {
    mockApi({ ...adminRoutes, ...homeRoutes });
    renderApp(path);
    await screen.findByRole("heading", { level: 1, name: heading });
    // 運営の人として表示できていることを、画面の切り替えのリンクで確かめる
    expect(screen.getByRole("link", { name: "運営画面へ" })).toBeTruthy();
    expect(logoHref()).toBe("/");
  },
);

test("メンバーのホームでは、ロゴはホーム（/）へ移る", async () => {
  mockApi(homeRoutes);
  renderApp("/");
  await screen.findByRole("heading", { level: 1, name: "ホーム" });
  expect(screen.queryByRole("link", { name: "運営画面へ" })).toBeNull();
  expect(logoHref()).toBe("/");
});

test("スキップリンクを押すと本文（main）へフォーカスが移り、次の Tab で本文の最初の操作へ進む。URL は変えない", async () => {
  mockApi(rankingRoutes);
  const { location } = renderApp("/ranking");
  await screen.findByRole("heading", { level: 1, name: "ランキング" });

  // ページの先頭から Tab を押すと、最初にスキップリンクに来る
  await userEvent.tab();
  const skip = screen.getByRole("link", { name: "本文へ移動" });
  expect(document.activeElement).toBe(skip);

  await userEvent.keyboard("{Enter}");
  const main = screen.getByRole("main");
  expect(document.activeElement).toBe(main);
  // ログイン後の戻り先に #main が載らないよう、URL は変えない
  expect(location()).toBe("/ranking");

  await userEvent.tab();
  // ヘッダーの操作を飛ばして、本文の最初のリンク（ランキングの期間）へ進む
  expect(document.activeElement).toBe(within(main).getByRole("link", { name: "今週" }));
});

test("ログアウトが 429（操作が多すぎる）なら、少し待つよう案内する", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    ...rankingRoutes,
    "POST /api/auth/logout": () =>
      Response.json({ ok: false, error: "rate_limited" }, { status: 429 }),
  });
  renderApp("/ranking");
  await screen.findByRole("heading", { level: 1, name: "ランキング" });

  await userEvent.click(screen.getByRole("button", { name: "ログアウト" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(
    "ログアウトできませんでしたまだログインしたままです。操作が多すぎます。少し待ってからもう一度お試しください。",
  );
});

test("ログアウトに失敗したら決まった文だけを出し（内部のエラーは出さない）、別のページへ移ると消す。戻っても出し直さない", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    ...rankingRoutes,
    "POST /api/auth/logout": () => new Response(null, { status: 500 }),
  });
  const { navigate, back } = renderApp("/ranking");
  await screen.findByRole("heading", { level: 1, name: "ランキング" });

  await userEvent.click(screen.getByRole("button", { name: "ログアウト" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toBe(
    "ログアウトできませんでしたまだログインしたままです。もう一度お試しください。",
  );

  await act(() => navigate("/no-such-page"));
  await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" });
  expect(screen.queryByText("ログアウトできませんでした")).toBeNull();

  // 「戻る」で失敗したときの場所に戻っても、古いエラーは出し直さない
  await act(() => back());
  await screen.findByRole("heading", { level: 1, name: "ランキング" });
  expect(screen.queryByText("ログアウトできませんでした")).toBeNull();
});

test("ログアウトの応答を待つあいだに別のページへ移っていても、失敗は移った先で出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const response = deferred<Response>();
  mockApi({
    ...rankingRoutes,
    "POST /api/auth/logout": () => response.promise,
  });
  const { navigate } = renderApp("/ranking");
  await screen.findByRole("heading", { level: 1, name: "ランキング" });

  await userEvent.click(screen.getByRole("button", { name: "ログアウト" }));
  await act(() => navigate("/no-such-page"));
  await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" });

  await act(async () => response.resolve(new Response(null, { status: 500 })));
  expect((await screen.findByRole("alert")).textContent).toContain("ログアウトできませんでした");
});
