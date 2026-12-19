import type { AnnouncementDetail } from "@app/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { UNREAD_COUNT_KEY, callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";

// 手で書いたお知らせの詳細（#61）。既読にする、本文のリンク化、見つからない、運営の編集・削除

const N1 = "00000000-0000-4000-8000-0000000000c1";
const admin = { ...me, isAdmin: true };

function detail(overrides: Partial<AnnouncementDetail> = {}): AnnouncementDetail {
  return {
    id: N1,
    title: "合宿のお知らせ",
    body: "3 月に合宿をします。\n申し込みは https://example.com/form から。",
    createdAt: "2026-12-19T09:05:00.000Z",
    updatedAt: "2026-12-19T09:05:00.000Z",
    read: false,
    ...overrides,
  };
}

const emptyList = {
  "GET /api/notifications": () => Response.json({ items: [], nextCursor: null }),
};

test("タイトル・投稿した日時・本文（改行そのまま、https の URL はリンク）と、一覧へ戻るリンクを出す。書いた運営は出さない", async () => {
  mockApi({
    [`GET /api/notifications/${N1}`]: () => Response.json(detail()),
    [`POST /api/notifications/${N1}/read`]: () => Response.json({ ok: true }),
  });
  renderApp(`/notifications/${N1}`);
  expect(await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" })).toBeTruthy();
  expect(screen.getByText(/2026年12月19日 18:05/)).toBeTruthy();
  const body = screen.getByRole("heading", { level: 2, name: "本文" }).parentElement!;
  expect(body.textContent).toContain("3 月に合宿をします。\n申し込みは");
  const link = within(body).getByRole("link", { name: /https:\/\/example\.com\/form/ });
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
  expect(screen.getByRole("link", { name: "お知らせの一覧へ戻る" }).getAttribute("href")).toBe(
    "/notifications",
  );
  // メンバーには編集・削除を出さない
  expect(screen.queryByRole("link", { name: "編集" })).toBeNull();
  expect(screen.queryByRole("button", { name: "削除" })).toBeNull();
});

test("未読のお知らせを開いたら、既読にしてベルの数字を 1 減らす（URL から直接開いたときも）", async () => {
  const read = deferred<Response>();
  const fetchMock = mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 2 }),
    [`GET /api/notifications/${N1}`]: () => Response.json(detail()),
    [`POST /api/notifications/${N1}/read`]: () => read.promise,
  });
  renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  expect(await screen.findByRole("link", { name: "お知らせ（未読 1 件）" })).toBeTruthy();
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(1);
  await act(async () => read.resolve(Response.json({ ok: true })));
});

test("既読のお知らせを開いても、既読の送信はせず、数字も減らさない", async () => {
  const fetchMock = mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 2 }),
    [`GET /api/notifications/${N1}`]: () => Response.json(detail({ read: true })),
  });
  renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  expect(await screen.findByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(0);
});

test("一覧で押して開いたお知らせは、詳細でもう一度数字を減らさない", async () => {
  const fetchMock = mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 3 }),
    "GET /api/notifications": () =>
      Response.json({
        items: [
          {
            id: N1,
            kind: "announcement",
            title: "合宿のお知らせ",
            points: null,
            taskId: null,
            createdAt: "2026-12-19T09:05:00.000Z",
            read: false,
          },
        ],
        nextCursor: null,
      }),
    // 一覧で押した既読の送信が終わる前に、詳細が「未読」の応答を返す
    [`GET /api/notifications/${N1}`]: () => Response.json(detail({ read: false })),
    [`POST /api/notifications/${N1}/read`]: () => deferred<Response>().promise,
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });
  await userEvent.click(
    within(screen.getByRole("list", { name: "お知らせの一覧" })).getByRole("link"),
  );
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(1);
});

test("ないお知らせ（404）は「見つかりません」を出す", async () => {
  mockApi({ [`GET /api/notifications/${N1}`]: () => new Response(null, { status: 404 }) });
  renderApp(`/notifications/${N1}`);
  expect(
    await screen.findByRole("heading", { level: 1, name: "お知らせが見つかりません" }),
  ).toBeTruthy();
});

test("ID の形でない URL は、API を呼ばずに「見つかりません」を出す", async () => {
  const fetchMock = mockApi({});
  renderApp("/notifications/..%2Fread-all");
  expect(
    await screen.findByRole("heading", { level: 1, name: "お知らせが見つかりません" }),
  ).toBeTruthy();
  expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("read-all"))).toHaveLength(
    0,
  );
});

test("読み込みに失敗したら、やり直しを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({ [`GET /api/notifications/${N1}`]: () => new Response(null, { status: 500 }) });
  renderApp(`/notifications/${N1}`);
  expect(await screen.findByText("お知らせを読み込めませんでした")).toBeTruthy();
  expect(screen.getByRole("button", { name: "もう一度読み込む" })).toBeTruthy();
});

test("運営には「編集」と「削除」を出す。編集は運営画面の編集ページへ移る", async () => {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    [`GET /api/notifications/${N1}`]: () => Response.json(detail({ read: true })),
  });
  renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  expect(screen.getByRole("link", { name: "編集" }).getAttribute("href")).toBe(
    `/admin/notifications/${N1}/edit`,
  );
  expect(screen.getByRole("button", { name: "削除" })).toBeTruthy();
});

test("削除は確認を挟み、確定したら応答の ID に DELETE を送って一覧へ移る。やめたら「削除」へフォーカスを戻す", async () => {
  const pending = deferred<Response>();
  const fetchMock = mockApi({
    ...emptyList,
    "GET /api/auth/me": () => Response.json({ user: admin }),
    [`GET /api/notifications/${N1}`]: () => Response.json(detail({ read: true })),
    [`DELETE /api/admin/notifications/${N1}`]: () => pending.promise,
  });
  const { location } = renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });

  const opener = screen.getByRole("button", { name: "削除" });
  await userEvent.click(opener);
  const confirm = screen.getByRole("group", { name: "このお知らせを削除しますか？" });
  expect(confirm.textContent).toContain("全員のお知らせの一覧から消えます。元に戻せません。");
  // 取り消せない操作なので、確定ボタンではなく問いかけへフォーカスを移す
  expect(document.activeElement?.textContent).toBe("このお知らせを削除しますか？");
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "このお知らせを削除しますか？" })).toBeNull();
  expect(document.activeElement).toBe(opener);

  await userEvent.click(opener);
  await userEvent.click(screen.getByRole("button", { name: "削除を確定する" }));
  expect(screen.getByRole("button", { name: "送信中…" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(callsTo(fetchMock, `/api/admin/notifications/${N1}`)).toHaveLength(1);

  await act(async () => pending.resolve(new Response(null, { status: 204 })));
  await screen.findByText("お知らせはまだありません。");
  expect(location()).toBe("/notifications");
});

test("削除に失敗したら、確認を閉じて結果を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    [`GET /api/notifications/${N1}`]: () => Response.json(detail({ read: true })),
    [`DELETE /api/admin/notifications/${N1}`]: () => new Response(null, { status: 404 }),
  });
  renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  await userEvent.click(screen.getByRole("button", { name: "削除" }));
  await userEvent.click(screen.getByRole("button", { name: "削除を確定する" }));

  const result = await findResult("お知らせを削除できませんでした");
  expect(describedText(result)).toContain("すでに削除された可能性があります");
  await waitFor(() =>
    expect(screen.queryByRole("group", { name: "このお知らせを削除しますか？" })).toBeNull(),
  );
});

test("削除が 429（操作が多すぎる）なら、確認を閉じて、少し待つよう案内する", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    [`GET /api/notifications/${N1}`]: () => Response.json(detail({ read: true })),
    [`DELETE /api/admin/notifications/${N1}`]: () => new Response(null, { status: 429 }),
  });
  renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  await userEvent.click(screen.getByRole("button", { name: "削除" }));
  await userEvent.click(screen.getByRole("button", { name: "削除を確定する" }));
  const result = await findResult("お知らせを削除できませんでした");
  expect(describedText(result)).toContain(
    "操作が多すぎます。少し待ってからもう一度お試しください。",
  );
  expect(screen.queryByRole("group", { name: "このお知らせを削除しますか？" })).toBeNull();
  expect(consoleError.mock.calls.flat().join(" ")).not.toContain("お知らせの削除に失敗しました");
});
