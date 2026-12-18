import type { TimelineItem, TimelineResponse } from "@app/shared";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { TimelineSection } from "./TimelineSection";

function item(id: string, taskTitle = `タスク${id}`): TimelineItem {
  return {
    id,
    user: publicUser(`u${id}`, `ユーザー${id}`),
    taskTitle,
    points: 10,
    createdAt: "2026-12-19T09:30:00.000Z",
  };
}

function renderSection() {
  // 名前のリンクを使うので、ルーターの中に置く
  render(
    <MemoryRouter>
      <TimelineSection />
    </MemoryRouter>,
  );
}

const list = () => screen.getByRole("list", { name: "みんなの獲得" });

test("だれが・どのタスクで・何点・いつ（日本時間）を出し、名前はユーザーのページへのリンクになる", async () => {
  mockApi({
    "GET /api/timeline": () =>
      Response.json({
        items: [item("1", "README を書く")],
        nextCursor: null,
      } satisfies TimelineResponse),
  });
  renderSection();

  const row = within(await screen.findByRole("list", { name: "みんなの獲得" })).getByRole(
    "listitem",
  );
  expect(row.textContent).toContain("ユーザー1さんが『README を書く』をクリア+10pt");
  expect(row.textContent).toContain("2026年12月19日 18:30");
  expect(within(row).getByRole("link", { name: "ユーザー1" }).getAttribute("href")).toBe(
    "/users/u1",
  );
  // 続きがなければ「もっと見る」は出さない
  expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
});

test("「もっと見る」で nextCursor を渡して続きを足し、続きがなくなるとボタンが消える", async () => {
  const fetchMock = mockApi({
    "GET /api/timeline": (url) =>
      Response.json(
        url.searchParams.get("cursor") === "cursor-1"
          ? { items: [item("3")], nextCursor: null }
          : { items: [item("1"), item("2")], nextCursor: "cursor-1" },
      ),
  });
  renderSection();

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText(/タスク3/)).toBeTruthy();
  expect(within(list()).getAllByRole("listitem")).toHaveLength(3);
  expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
  // 最初は cursor なし、続きは前の応答の nextCursor をそのまま渡す
  expect(callsTo(fetchMock, "/api/timeline").map((url) => url.searchParams.get("cursor"))).toEqual([
    null,
    "cursor-1",
  ]);
});

test("応答を待つあいだに何度押しても 1 回しか呼ばず、重なった行は足さない", async () => {
  const next = deferred<Response>();
  const fetchMock = mockApi({
    "GET /api/timeline": (url) =>
      url.searchParams.has("cursor")
        ? next.promise
        : Response.json({ items: [item("1"), item("2")], nextCursor: "cursor-1" }),
  });
  renderSection();

  const button = await screen.findByRole("button", { name: "もっと見る" });
  await userEvent.click(button);
  await userEvent.click(button);
  await userEvent.click(button);
  expect(callsTo(fetchMock, "/api/timeline")).toHaveLength(2);
  expect(screen.getByText("読み込み中…")).toBeTruthy();

  // 待っているあいだに新しい獲得が入り、前のページの最後の行がもう一度返ってきた場合
  next.resolve(Response.json({ items: [item("2"), item("3")], nextCursor: null }));
  expect(await screen.findByText(/タスク3/)).toBeTruthy();
  expect(within(list()).getAllByRole("listitem")).toHaveLength(3);
});

test("続きを読み込めなかったら、エラーを出して、もう一度押せる", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  mockApi({
    "GET /api/timeline": (url) => {
      if (!url.searchParams.has("cursor")) {
        return Response.json({ items: [item("1")], nextCursor: "cursor-1" });
      }
      return fail
        ? new Response(null, { status: 500 })
        : Response.json({ items: [item("2")], nextCursor: null });
    },
  });
  renderSection();

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText("続きを読み込めませんでした")).toBeTruthy();
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText(/タスク2/)).toBeTruthy();
  expect(screen.queryByText("続きを読み込めませんでした")).toBeNull();
});

test("0 件のときは、まだだれも獲得していないことを出す", async () => {
  mockApi({ "GET /api/timeline": () => Response.json({ items: [], nextCursor: null }) });
  renderSection();

  expect(await screen.findByText(/まだ、だれもポイントを獲得していません/)).toBeTruthy();
  expect(screen.queryByRole("list", { name: "みんなの獲得" })).toBeNull();
});

test("ホームには、あいさつと今週のランキングと一緒にみんなの獲得が出る", async () => {
  mockApi({
    "GET /api/timeline": () => Response.json({ items: [item("1")], nextCursor: null }),
    "GET /api/me/summary": () => Response.json({ ok: false, error: "x" }, { status: 500 }),
    "GET /api/ranking": () => Response.json({ ok: false, error: "x" }, { status: 500 }),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderApp("/");

  expect(await screen.findByRole("list", { name: "みんなの獲得" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "あいさつ" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "今週のランキング" })).toBeTruthy();
  // 開発中の確認用の枠は、もう出さない
  expect(screen.queryByRole("heading", { name: "DB との接続（確認用）" })).toBeNull();
  // ヘッダーに、ランキングとマイページへのリンクがある
  const nav = screen.getByRole("navigation", { name: "メイン" });
  expect(within(nav).getByRole("link", { name: "ランキング" }).getAttribute("href")).toBe(
    "/ranking",
  );
  expect(within(nav).getByRole("link", { name: "マイページ" }).getAttribute("href")).toBe("/me");
});

test("読み込めなかったら、エラーとやり直しのボタンを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  mockApi({
    "GET /api/timeline": () =>
      fail
        ? new Response(null, { status: 500 })
        : Response.json({ items: [item("1")], nextCursor: null }),
  });
  renderSection();

  expect(await screen.findByText("みんなの獲得を読み込めませんでした")).toBeTruthy();
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
  expect(await screen.findByRole("list", { name: "みんなの獲得" })).toBeTruthy();
});

test("画面を離れたあとに応答が届いても、警告や例外を出さない", async () => {
  const errors = vi.spyOn(console, "error");
  const warns = vi.spyOn(console, "warn");
  const firstPage = deferred<Response>();
  const nextPage = deferred<Response>();
  mockApi({
    "GET /api/timeline": (url) =>
      url.searchParams.has("cursor") ? nextPage.promise : firstPage.promise,
  });

  // 最初の読み込みを待っているあいだに離れる
  const first = render(
    <MemoryRouter>
      <TimelineSection />
    </MemoryRouter>,
  );
  first.unmount();
  firstPage.resolve(Response.json({ items: [item("1")], nextCursor: "cursor-1" }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  // 「もっと見る」の応答を待っているあいだに離れる
  const firstAgain = deferred<Response>();
  mockApi({
    "GET /api/timeline": (url) =>
      url.searchParams.has("cursor") ? nextPage.promise : firstAgain.promise,
  });
  const second = render(
    <MemoryRouter>
      <TimelineSection />
    </MemoryRouter>,
  );
  firstAgain.resolve(Response.json({ items: [item("1")], nextCursor: "cursor-1" }));
  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  second.unmount();
  nextPage.resolve(Response.json({ items: [item("2")], nextCursor: null }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(errors).not.toHaveBeenCalled();
  expect(warns).not.toHaveBeenCalled();
});
