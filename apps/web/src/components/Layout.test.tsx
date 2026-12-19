import { screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { me, mockApi, renderApp } from "../../test/fake-api";

// 全ページ共通の枠（ヘッダーのナビなど）

const admin = { ...me, isAdmin: true };

/** 運営画面のページが読む API。中身は各ページのテストで確かめるので、空の応答を返す */
const adminRoutes = {
  "GET /api/auth/me": () => Response.json({ user: admin }),
  "GET /api/admin/submissions": () => Response.json({ items: [] }),
  "GET /api/admin/recent-grants": () => Response.json({ items: [] }),
  "GET /api/admin/members": () => Response.json({ items: [] }),
  "GET /api/tasks": () => Response.json([]),
};

/** ランキングのページが読む API */
const rankingRoutes = {
  "GET /api/ranking": () =>
    Response.json({
      period: "week",
      weekStart: "2026-12-13T15:00:00.000Z",
      nextWeekStart: "2026-12-20T15:00:00.000Z",
      entries: [],
      me: { rank: null, points: 0 },
    }),
  "GET /api/ranking/rising": () =>
    Response.json({
      weekStart: "2026-12-13T15:00:00.000Z",
      nextWeekStart: "2026-12-20T15:00:00.000Z",
      entries: [],
    }),
};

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
  ]);
  expect(screen.queryByRole("navigation", { name: "メイン" })).toBeNull();
});

test.each([
  ["/admin", "ホーム"],
  ["/admin/submissions", "承認待ち"],
  ["/admin/tasks", "タスク"],
  ["/admin/tasks/new", "タスク"],
  ["/admin/members", "メンバー"],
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
