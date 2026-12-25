import type { UserProfileResponse } from "@app/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { callsOf } from "../../test/tasks";
import { spokenText, visibleText } from "../../test/text";

/** テストで使うユーザーの ID。本番と同じく UUID の形にする */
const U1 = "00000000-0000-4000-8000-0000000000b1";
const U2 = "00000000-0000-4000-8000-0000000000b2";
const NOBODY = "00000000-0000-4000-8000-0000000000b9";

function profile(fields: Partial<UserProfileResponse> = {}): UserProfileResponse {
  return {
    user: { ...publicUser(U1, "あおい"), avatarUrl: "https://example.com/a.png" },
    totalPoints: 120,
    weekPoints: 20,
    totalRank: 2,
    weekRank: null,
    history: {
      items: [
        {
          id: "e1",
          reason: "task",
          taskId: null,
          taskTitle: "README を書く",
          points: 20,
          createdAt: "2026-12-19T09:30:00.000Z",
        },
      ],
      nextCursor: null,
    },
    ...fields,
  };
}

test("名前・アイコン・GitHub のユーザー名・ポイントと順位・獲得履歴を出す", async () => {
  mockApi({ [`GET /api/users/${U1}`]: () => Response.json(profile()) });
  renderApp(`/users/${U1}`);

  expect(
    await screen.findByRole("heading", { name: "あおい さんのページ", level: 1 }),
  ).toBeTruthy();
  expect(screen.getByText(`@${U1}-gh`)).toBeTruthy();
  expect(document.querySelector('img[src="https://example.com/a.png"]')).not.toBeNull();
  const standing = (label: string) =>
    screen.getByText(label, { selector: "dt" }).nextElementSibling;
  expect(visibleText(standing("累計"))).toBe("120pt順位: 2位");
  expect(spokenText(standing("累計"))).toBe("120ポイント順位: 2位");
  expect(visibleText(standing("今週"))).toBe("20pt順位: なし");
  expect(spokenText(standing("今週"))).toBe("20ポイント順位: なし");
  const row = within(screen.getByRole("list", { name: "獲得履歴" })).getByRole("listitem");
  expect(row.textContent).toContain("『README を書く』をクリア");
  expect(visibleText(row)).toContain("+20pt");
  expect(spokenText(row)).toContain("プラス20ポイント");
  expect(row.textContent).toContain("2026年12月19日 18:30");
  // ほかの人のページでは、マイページへの案内は出さない
  expect(screen.queryByText("あなたのページです")).toBeNull();
});

test("いないユーザーなら「見つかりません」を出す", async () => {
  mockApi({
    [`GET /api/users/${NOBODY}`]: () =>
      Response.json({ ok: false, error: "not_found" }, { status: 404 }),
  });
  renderApp(`/users/${NOBODY}`);

  expect(await screen.findByRole("heading", { name: "ユーザーが見つかりません" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "ランキングへ戻る" }).getAttribute("href")).toBe(
    "/ranking",
  );
});

test.each([
  ["パスを差し替える値", "..%2F..%2Fadmin%2Fsubmissions"],
  ["「..」", ".."],
  ["使えない文字（空白）を含む値", "a%20b"],
])("URL の ID が %s なら、API を呼ばずに「見つかりません」を出す", async (_, userId) => {
  const fetchMock = mockApi({});
  renderApp(`/users/${userId}`);

  expect(await screen.findByRole("heading", { name: "ユーザーが見つかりません" })).toBeTruthy();
  // ログイン状態の確認のほかは、何も呼んでいない
  expect(callsOf(fetchMock)).toEqual([]);
});

test("アプリの中で、いないユーザーのページへ移ったら、「見つかりません」の見出しへフォーカスを移す", async () => {
  mockApi({
    [`GET /api/users/${U1}`]: () => Response.json(profile()),
    [`GET /api/users/${NOBODY}`]: () =>
      Response.json({ ok: false, error: "not_found" }, { status: 404 }),
  });
  const { navigate } = renderApp(`/users/${U1}`);
  await screen.findByRole("heading", { name: "あおい さんのページ", level: 1 });

  navigate(`/users/${NOBODY}`);
  const heading = await screen.findByRole("heading", { name: "ユーザーが見つかりません" });
  await waitFor(() => expect(document.activeElement).toBe(heading));
});

test("自分の ID のときは、マイページへの案内を出す", async () => {
  mockApi({
    [`GET /api/users/${me.id}`]: () =>
      Response.json(
        profile({ user: publicUser(me.id, me.name), history: { items: [], nextCursor: null } }),
      ),
  });
  renderApp(`/users/${me.id}`);

  const notice = (await screen.findByText("あなたのページです")).closest<HTMLElement>(
    '[role="status"]',
  )!;
  expect(within(notice).getByRole("link", { name: "マイページ" }).getAttribute("href")).toBe("/me");
  expect(screen.getByText("まだ、ポイントを獲得していません。")).toBeTruthy();
});

test("履歴の「もっと見る」は、そのユーザーの history に nextCursor を渡す", async () => {
  const fetchMock = mockApi({
    [`GET /api/users/${U1}`]: () =>
      Response.json(profile({ history: { ...profile().history, nextCursor: "cursor-1" } })),
    [`GET /api/users/${U1}/history`]: () =>
      Response.json({
        items: [
          {
            id: "e0",
            reason: "task",
            taskId: null,
            taskTitle: "写真を撮る",
            points: 5,
            createdAt: "2026-12-18T09:30:00.000Z",
          },
        ],
        nextCursor: null,
      }),
  });
  renderApp(`/users/${U1}`);

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText("『写真を撮る』をクリア")).toBeTruthy();
  expect(
    callsTo(fetchMock, `/api/users/${U1}/history`).map((url) => url.searchParams.get("cursor")),
  ).toEqual(["cursor-1"]);
  // 最後のページを読んでボタンが消えたら、読み切ったことを出し、フォーカスを body に落とさずそこへ移す
  expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByText("すべて表示しました。")),
  );
});

test("最初から続きがない履歴では、「すべて表示しました。」は出さない", async () => {
  mockApi({ [`GET /api/users/${U1}`]: () => Response.json(profile()) });
  renderApp(`/users/${U1}`);
  expect(await screen.findByText("『README を書く』をクリア")).toBeTruthy();
  expect(screen.queryByText("すべて表示しました。")).toBeNull();
});

test("続きがまだあるときは、「もっと見る」が残り、フォーカスもそこに残る", async () => {
  mockApi({
    [`GET /api/users/${U1}`]: () =>
      Response.json(profile({ history: { ...profile().history, nextCursor: "cursor-1" } })),
    [`GET /api/users/${U1}/history`]: () =>
      Response.json({
        items: [
          {
            id: "e0",
            reason: "task",
            taskId: null,
            taskTitle: "写真を撮る",
            points: 5,
            createdAt: "2026-12-18T09:30:00.000Z",
          },
        ],
        nextCursor: "cursor-2",
      }),
  });
  renderApp(`/users/${U1}`);
  const more = await screen.findByRole("button", { name: "もっと見る" });
  await userEvent.click(more);
  expect(await screen.findByText("『写真を撮る』をクリア")).toBeTruthy();
  expect(document.activeElement).toBe(more);
  expect(screen.queryByText("すべて表示しました。")).toBeNull();
});

test("別のユーザーへ移ったあとに、前のユーザーの応答が遅れて届いても混ざらない", async () => {
  const first = deferred<Response>();
  mockApi({
    [`GET /api/users/${U1}`]: () => first.promise,
    [`GET /api/users/${U2}`]: () =>
      Response.json(
        profile({ user: publicUser(U2, "ぼたん"), history: { items: [], nextCursor: null } }),
      ),
  });
  const { navigate } = renderApp(`/users/${U1}`);

  navigate(`/users/${U2}`);
  expect(
    await screen.findByRole("heading", { name: "ぼたん さんのページ", level: 1 }),
  ).toBeTruthy();

  first.resolve(Response.json(profile()));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByRole("heading", { name: "ぼたん さんのページ", level: 1 })).toBeTruthy();
  expect(screen.queryByText("『README を書く』をクリア")).toBeNull();
});

test("前のユーザーの「もっと見る」の応答が、移ったあとに届いても、新しいユーザーの履歴に足さない", async () => {
  const errors = vi.spyOn(console, "error");
  const more = deferred<Response>();
  mockApi({
    [`GET /api/users/${U1}`]: () =>
      Response.json(profile({ history: { ...profile().history, nextCursor: "cursor-1" } })),
    [`GET /api/users/${U1}/history`]: () => more.promise,
    [`GET /api/users/${U2}`]: () =>
      Response.json(
        profile({
          user: publicUser(U2, "ぼたん"),
          history: {
            items: [
              {
                id: "x1",
                reason: "task",
                taskId: null,
                taskTitle: "写真を撮る",
                points: 5,
                createdAt: "2026-12-18T09:30:00.000Z",
              },
            ],
            nextCursor: null,
          },
        }),
      ),
  });
  const { navigate } = renderApp(`/users/${U1}`);

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  navigate(`/users/${U2}`);
  expect(await screen.findByText("『写真を撮る』をクリア")).toBeTruthy();

  more.resolve(
    Response.json({
      items: [
        {
          id: "e0",
          reason: "task",
          taskId: null,
          taskTitle: "古いタスク",
          points: 5,
          createdAt: "2026-12-17T09:30:00.000Z",
        },
      ],
      nextCursor: null,
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  const rows = within(screen.getByRole("list", { name: "獲得履歴" })).getAllByRole("listitem");
  expect(rows).toHaveLength(1);
  expect(screen.queryByText(/古いタスク/)).toBeNull();
  expect(errors).not.toHaveBeenCalled();
});

test("獲得履歴の出会いの行は「△△ さんと会った」と出す", async () => {
  mockApi({
    [`GET /api/users/${U1}`]: () =>
      Response.json(
        profile({
          history: {
            items: [
              {
                id: "e2",
                reason: "encounter",
                taskId: null,
                taskTitle: "りんご さんと会った",
                points: 10,
                createdAt: "2026-12-19T09:30:00.000Z",
              },
            ],
            nextCursor: null,
          },
        }),
      ),
  });
  renderApp(`/users/${U1}`);

  const row = within(await screen.findByRole("list", { name: "獲得履歴" })).getByRole("listitem");
  expect(within(row).getByText("りんご さんと会った")).toBeTruthy();
  expect(row.textContent).not.toContain("『");
  expect(row.textContent).not.toContain("クリア");
});

describe("運営の画面から来たときの戻り先（#78）", () => {
  const MEMBERS = {
    "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }),
    "GET /api/admin/members": () =>
      Response.json({
        items: [
          {
            ...publicUser(U1, "あおい"),
            isAdmin: false,
            isConfiguredAdmin: false,
            disabledAt: null,
          },
        ],
      }),
    [`GET /api/users/${U1}`]: () => Response.json(profile()),
  };

  test("メンバーの画面で名前を押すと、「運営の画面へ戻る」で元の画面に戻れる", async () => {
    const user = userEvent.setup();
    mockApi(MEMBERS);
    const { location } = renderApp("/admin/members");
    await user.click(await screen.findByRole("link", { name: "あおい" }));
    await screen.findByRole("heading", { name: "あおい さんのページ", level: 1 });
    await user.click(screen.getByRole("link", { name: "運営の画面へ戻る" }));
    expect(location()).toBe("/admin/members");
  });

  test("URL を直接開いたときは出さない", async () => {
    mockApi(MEMBERS);
    renderApp(`/users/${U1}`);
    await screen.findByRole("heading", { name: "あおい さんのページ", level: 1 });
    expect(screen.queryByRole("link", { name: "運営の画面へ戻る" })).toBeNull();
  });
});

test("獲得履歴のタスク名は、そのタスクへのリンクになる", async () => {
  const base = profile();
  mockApi({
    [`GET /api/users/${U1}`]: () =>
      Response.json({
        ...base,
        history: { items: [{ ...base.history.items[0]!, taskId: "t1" }], nextCursor: null },
      }),
  });
  renderApp(`/users/${U1}`);
  const link = await screen.findByRole("link", { name: "『README を書く』" });
  expect(link.getAttribute("href")).toBe("/tasks/t1");
});
