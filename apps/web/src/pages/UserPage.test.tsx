import type { UserProfileResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, publicUser, renderApp } from "../../test/fake-api";

function profile(fields: Partial<UserProfileResponse> = {}): UserProfileResponse {
  return {
    user: { ...publicUser("u1", "あおい"), avatarUrl: "https://example.com/a.png" },
    totalPoints: 120,
    weekPoints: 20,
    totalRank: 2,
    weekRank: null,
    history: {
      items: [
        { id: "e1", taskTitle: "README を書く", points: 20, createdAt: "2026-12-19T09:30:00.000Z" },
      ],
      nextCursor: null,
    },
    ...fields,
  };
}

test("名前・アイコン・GitHub のユーザー名・ポイントと順位・獲得履歴を出す", async () => {
  mockApi({ "GET /api/users/u1": () => Response.json(profile()) });
  renderApp("/users/u1");

  expect(
    await screen.findByRole("heading", { name: "あおい さんのページ", level: 1 }),
  ).toBeTruthy();
  expect(screen.getByText("@u1-gh")).toBeTruthy();
  expect(document.querySelector('img[src="https://example.com/a.png"]')).not.toBeNull();
  expect(screen.getByText("累計", { selector: "dt" }).nextElementSibling?.textContent).toBe(
    "120pt順位: 2位",
  );
  expect(screen.getByText("今週", { selector: "dt" }).nextElementSibling?.textContent).toBe(
    "20pt順位: —",
  );
  const row = within(screen.getByRole("list", { name: "獲得履歴" })).getByRole("listitem");
  expect(row.textContent).toContain("『README を書く』をクリア");
  expect(row.textContent).toContain("+20pt");
  expect(row.textContent).toContain("2026年12月19日 18:30");
  // ほかの人のページでは、マイページへの案内は出さない
  expect(screen.queryByText("あなたのページです")).toBeNull();
});

test("いないユーザーなら「見つかりません」を出す", async () => {
  mockApi({
    "GET /api/users/nobody": () =>
      Response.json({ ok: false, error: "not_found" }, { status: 404 }),
  });
  renderApp("/users/nobody");

  expect(await screen.findByRole("heading", { name: "ユーザーが見つかりません" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "ランキングへ戻る" }).getAttribute("href")).toBe(
    "/ranking",
  );
});

test("自分の ID のときは、マイページへの案内を出す", async () => {
  mockApi({
    "GET /api/users/user-me": () =>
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
    "GET /api/users/u1": () =>
      Response.json(profile({ history: { ...profile().history, nextCursor: "cursor-1" } })),
    "GET /api/users/u1/history": () =>
      Response.json({
        items: [
          { id: "e0", taskTitle: "写真を撮る", points: 5, createdAt: "2026-12-18T09:30:00.000Z" },
        ],
        nextCursor: null,
      }),
  });
  renderApp("/users/u1");

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText("『写真を撮る』をクリア")).toBeTruthy();
  expect(
    callsTo(fetchMock, "/api/users/u1/history").map((url) => url.searchParams.get("cursor")),
  ).toEqual(["cursor-1"]);
});

test("別のユーザーへ移ったあとに、前のユーザーの応答が遅れて届いても混ざらない", async () => {
  const first = deferred<Response>();
  mockApi({
    "GET /api/users/u1": () => first.promise,
    "GET /api/users/u2": () =>
      Response.json(
        profile({ user: publicUser("u2", "ぼたん"), history: { items: [], nextCursor: null } }),
      ),
  });
  const { navigate } = renderApp("/users/u1");

  navigate("/users/u2");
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
    "GET /api/users/u1": () =>
      Response.json(profile({ history: { ...profile().history, nextCursor: "cursor-1" } })),
    "GET /api/users/u1/history": () => more.promise,
    "GET /api/users/u2": () =>
      Response.json(
        profile({
          user: publicUser("u2", "ぼたん"),
          history: {
            items: [
              {
                id: "x1",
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
  const { navigate } = renderApp("/users/u1");

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  navigate("/users/u2");
  expect(await screen.findByText("『写真を撮る』をクリア")).toBeTruthy();

  more.resolve(
    Response.json({
      items: [
        { id: "e0", taskTitle: "古いタスク", points: 5, createdAt: "2026-12-17T09:30:00.000Z" },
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
