import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { UNREAD_COUNT_KEY, callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { spokenText } from "../../test/text";

// ヘッダーのお知らせのベル（#61）。件数と名前、現在地、取り直すとき

const admin = { ...me, isAdmin: true };

/** ランキングのページが読む API（ベルを見るための、中身のないページとして使う） */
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

const emptyList = {
  "GET /api/notifications": () => Response.json({ items: [], nextCursor: null }),
};

const unreadCount = (count: number) => ({ [UNREAD_COUNT_KEY]: () => Response.json({ count }) });

function accountNav() {
  return screen.getByRole("navigation", { name: "アカウント" });
}

test.each([
  [0, "お知らせ", ""],
  [3, "お知らせ（未読 3 件）", "3"],
  [9, "お知らせ（未読 9 件）", "9"],
  [10, "お知らせ（未読 10 件）", "9+"],
  [100, "お知らせ（未読 100 件以上）", "9+"],
])("未読が %i 件なら、名前は「%s」、見える数字は「%s」", async (count, name, visible) => {
  mockApi({ ...rankingRoutes, ...unreadCount(count) });
  renderApp("/ranking");
  const bell = await within(
    await screen.findByRole("navigation", { name: "アカウント" }),
  ).findByRole("link", { name });
  // 数字は見えるが読み上げない（件数はリンクの名前で伝える）
  expect(bell.textContent).toBe(visible);
  expect(spokenText(bell)).toBe("");
  expect(bell.getAttribute("href")).toBe("/notifications");
});

test("ベルはアカウントの並びの先頭に置く（メンバー画面と運営画面の両方）", async () => {
  mockApi({
    ...rankingRoutes,
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/admin/submissions": () => Response.json({ items: [] }),
    "GET /api/admin/recent-grants": () => Response.json({ items: [] }),
  });
  const { navigate } = renderApp("/ranking");
  await screen.findByRole("heading", { level: 1, name: "ランキング" });
  expect(within(accountNav()).getAllByRole("link")[0]?.getAttribute("aria-label")).toBe("お知らせ");

  await act(() => navigate("/admin"));
  await screen.findByRole("heading", { level: 1, name: "運営画面" });
  expect(within(accountNav()).getAllByRole("link")[0]?.getAttribute("aria-label")).toBe("お知らせ");
});

test("お知らせの一覧にいるあいだは aria-current を付け、ほかのページでは付けない", async () => {
  mockApi({ ...rankingRoutes, ...emptyList });
  const { navigate } = renderApp("/notifications");
  await screen.findByText("お知らせはまだありません。");
  expect(screen.getByRole("link", { name: "お知らせ" }).getAttribute("aria-current")).toBe("page");

  await act(() => navigate("/ranking"));
  await screen.findByRole("heading", { level: 1, name: "ランキング" });
  expect(screen.getByRole("link", { name: "お知らせ" }).getAttribute("aria-current")).toBeNull();
});

test("ログインしていないあいだは、ベルを出さず、件数も取りに行かない", async () => {
  const fetchMock = mockApi({ "GET /api/auth/me": () => Response.json({ user: null }) });
  renderApp("/login");
  await screen.findByRole("heading", { level: 1 });
  expect(screen.queryByRole("link", { name: /^お知らせ/ })).toBeNull();
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(0);
});

test("ページを移ったときと、タブが見える状態に戻ったときに、件数を取り直す", async () => {
  let count = 1;
  const fetchMock = mockApi({
    ...rankingRoutes,
    ...emptyList,
    [UNREAD_COUNT_KEY]: () => Response.json({ count }),
  });
  const { navigate } = renderApp("/ranking");
  await screen.findByRole("link", { name: "お知らせ（未読 1 件）" });
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(1);

  count = 2;
  await act(() => navigate("/notifications"));
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(2);

  count = 4;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await screen.findByRole("link", { name: "お知らせ（未読 4 件）" });
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(3);
});

test("遅れて届いた古い件数の応答で、新しい件数を上書きしない", async () => {
  const slow = deferred<Response>();
  let calls = 0;
  mockApi({
    ...rankingRoutes,
    ...emptyList,
    [UNREAD_COUNT_KEY]: () => {
      calls++;
      return calls === 1 ? slow.promise : Response.json({ count: 5 });
    },
  });
  const { navigate } = renderApp("/ranking");
  await screen.findByRole("heading", { level: 1, name: "ランキング" });
  await act(() => navigate("/notifications"));
  await screen.findByRole("link", { name: "お知らせ（未読 5 件）" });

  await act(async () => slow.resolve(Response.json({ count: 1 })));
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByRole("link", { name: "お知らせ（未読 5 件）" })).toBeTruthy();
});

test("件数を読めなかったら、エラーは出さず前の数字を残す。401 なら 0 にする", async () => {
  let respond: () => Response = () => Response.json({ count: 3 });
  mockApi({ ...rankingRoutes, ...emptyList, [UNREAD_COUNT_KEY]: () => respond() });
  // 通信の失敗は開発者ツールにだけ残す
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const { navigate } = renderApp("/ranking");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });

  respond = () => new Response(null, { status: 500 });
  await act(() => navigate("/notifications"));
  await screen.findByText("お知らせはまだありません。");
  await waitFor(() => expect(consoleError).toHaveBeenCalled());
  expect(screen.getByRole("link", { name: "お知らせ（未読 3 件）" })).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();

  respond = () => new Response(null, { status: 401 });
  await act(() => navigate("/ranking"));
  await screen.findByRole("link", { name: "お知らせ" });
  // ログイン状態の確かめ直しは呼ばない（ページごと読み込み中に替わらない）
  expect(screen.getByRole("heading", { level: 1, name: "ランキング" })).toBeTruthy();
});
