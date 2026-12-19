import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import {
  PENDING_COUNT_KEY,
  callsTo,
  deferred,
  me,
  mockApi,
  publicUser,
  renderApp,
} from "../test/fake-api";
import { spokenText } from "../test/text";

// 承認待ちの件数（運営のナビとホーム。#78）

const COUNT_PATH = "/api/admin/submissions/count";
const adminMe = { "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }) };
const emptyLists = {
  "GET /api/admin/submissions": () => Response.json({ items: [], truncated: false }),
  "GET /api/admin/recent-grants": () => Response.json({ items: [] }),
  "GET /api/admin/members": () => Response.json({ items: [] }),
};
const countOf = (count: number) => ({ [PENDING_COUNT_KEY]: () => Response.json({ count }) });

const navLink = async (name: string) =>
  within(await screen.findByRole("navigation", { name: "運営" })).findByRole("link", { name });

test.each([
  [0, "承認待ち", "承認待ち", "いま、承認待ちはありません。"],
  [3, "承認待ち（3 件）", "承認待ち3", "いま、承認待ちが 3 件あります。"],
  [12, "承認待ち（12 件）", "承認待ち9+", "いま、承認待ちが 12 件あります。"],
])(
  "承認待ちが %i 件なら、ナビの名前は「%s」、見える字は「%s」",
  async (count, name, visible, text) => {
    mockApi({ ...adminMe, ...countOf(count) });
    renderApp("/admin");
    expect(await screen.findByText(text)).toBeTruthy();
    const link = await navLink(name);
    expect(link.textContent).toBe(visible);
    // 数字の丸は読み上げない（件数はリンクの名前で伝える）
    expect(spokenText(link)).toBe("承認待ち");
  },
);

test("同じページのまま差し戻しても、ナビの件数を取り直す", async () => {
  const user = userEvent.setup();
  const P1 = "00000000-0000-4000-8000-0000000000c1";
  let pending = true;
  mockApi({
    ...adminMe,
    ...emptyLists,
    [PENDING_COUNT_KEY]: () => Response.json({ count: pending ? 1 : 0 }),
    "GET /api/admin/submissions": () =>
      Response.json({
        items: pending
          ? [
              {
                progressId: P1,
                user: publicUser("u1", "桃 花子"),
                task: {
                  id: "00000000-0000-4000-8000-0000000000a1",
                  title: "紹介文を書く",
                  type: "contribution",
                  submissionMethod: "discord",
                  rewardPoints: 25,
                },
                joinedAt: "2026-12-01T00:00:00.000Z",
                submittedAt: "2026-12-02T00:00:00.000Z",
              },
            ]
          : [],
        truncated: false,
      }),
    [`POST /api/admin/progress/${P1}/return`]: () => {
      pending = false;
      return Response.json({ ok: true, progressId: P1, status: "in_progress" });
    },
  });
  renderApp("/admin/submissions");
  await navLink("承認待ち（1 件）");
  // 同じ表示名の人を見分けられるよう、GitHub のユーザー名も出す
  expect(await screen.findByText("u1-gh")).toBeTruthy();

  await user.click(await screen.findByRole("button", { name: /^差し戻す/ }));
  await user.type(screen.getByRole("textbox"), "写真を足してください");
  await user.click(screen.getByRole("button", { name: "差し戻しを確定する" }));
  await navLink("承認待ち");
});

test("メンバーと、メンバー画面にいる運営では読まない。運営の画面へ移ると読む", async () => {
  const fetchMock = mockApi({
    ...adminMe,
    ...countOf(2),
    "GET /api/notifications": () => Response.json({ items: [], nextCursor: null }),
  });
  const { navigate } = renderApp("/notifications");
  await screen.findByRole("heading", { name: "お知らせ", level: 1 });
  expect(callsTo(fetchMock, COUNT_PATH)).toHaveLength(0);
  act(() => navigate("/admin"));
  await navLink("承認待ち（2 件）");
});

test("読めなくても画面にエラーを出さず、前の数字を残す", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  let ok = true;
  mockApi({
    ...adminMe,
    ...emptyLists,
    [PENDING_COUNT_KEY]: () =>
      ok ? Response.json({ count: 2 }) : new Response(null, { status: 500 }),
  });
  const { navigate } = renderApp("/admin");
  await navLink("承認待ち（2 件）");
  ok = false;
  act(() => navigate("/admin/members"));
  await waitFor(() => expect(error).toHaveBeenCalled());
  await navLink("承認待ち（2 件）");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("遅れて届いた古い件数で、新しい件数を上書きしない", async () => {
  const slow = deferred<Response>();
  let first = true;
  mockApi({
    ...adminMe,
    ...emptyLists,
    [PENDING_COUNT_KEY]: () => {
      if (!first) return Response.json({ count: 1 });
      first = false;
      return slow.promise;
    },
  });
  const { navigate } = renderApp("/admin");
  await navLink("承認待ち");
  act(() => navigate("/admin/members"));
  await navLink("承認待ち（1 件）");
  await act(async () => slow.resolve(Response.json({ count: 9 })));
  await navLink("承認待ち（1 件）");
});
