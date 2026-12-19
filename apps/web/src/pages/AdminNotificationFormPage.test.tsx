import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";

// 運営のお知らせの作成・編集（#61）。項目のエラー、作成、編集、見つからない

const N1 = "00000000-0000-4000-8000-0000000000c1";
const admin = { ...me, isAdmin: true };
const asAdmin = { "GET /api/auth/me": () => Response.json({ user: admin }) };

/** 送った本文。指定したパスへの最後の呼び出しの body を JSON として読む */
function sentBody(fetchMock: ReturnType<typeof mockApi>, method: string, pathname: string) {
  const call = fetchMock.mock.calls
    .filter(([input, init]) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
      return url.pathname === pathname && (init?.method ?? "GET").toUpperCase() === method;
    })
    .at(-1);
  return JSON.parse(String(call?.[1]?.body));
}

function saved(overrides: Partial<{ title: string; body: string }> = {}) {
  return {
    id: N1,
    title: "合宿のお知らせ",
    body: "3 月に合宿をします。",
    createdAt: "2026-12-19T09:05:00.000Z",
    updatedAt: "2026-12-19T09:05:00.000Z",
    ...overrides,
  };
}

test("運営ホームの「お知らせ」のカードから、作成のページへ移れる", async () => {
  mockApi(asAdmin);
  renderApp("/admin");
  await screen.findByRole("heading", { level: 1, name: "運営画面" });
  await userEvent.click(screen.getByRole("link", { name: "お知らせを作成する" }));
  expect(await screen.findByRole("heading", { level: 1, name: "お知らせを作成" })).toBeTruthy();
  // 運営のナビには足さない
  const nav = screen.getByRole("navigation", { name: "運営" });
  expect(within(nav).queryByRole("link", { name: /お知らせ/ })).toBeNull();
});

test("運営でない人が作成のページを開くと、メンバー画面へ戻される", async () => {
  mockApi({ "GET /api/tasks": () => Response.json({ items: [], truncated: false }) });
  const { location } = renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1 });
  expect(location()).toBe("/");
});

test("空のまま投稿すると、項目ごとのエラーと要約を出し、API は呼ばない", async () => {
  const fetchMock = mockApi(asAdmin);
  renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  const result = await findResult("お知らせを作成できませんでした");
  expect(describedText(result)).toContain("入力内容を確認してください");
  expect(screen.getByText("＊タイトルを入力してください")).toBeTruthy();
  expect(screen.getByText("＊本文を入力してください")).toBeTruthy();
  const title = screen.getByLabelText(/タイトル/);
  expect(title.getAttribute("aria-invalid")).toBe("true");
  expect(describedText(title)).toContain("タイトルを入力してください");
  expect(callsTo(fetchMock, "/api/admin/notifications")).toHaveLength(0);

  // 要約のリンクで、その欄へ移る
  await userEvent.click(within(result).getByRole("link", { name: "本文を入力してください" }));
  expect(document.activeElement).toBe(screen.getByLabelText(/本文/));
  // 直しはじめた項目のエラーは消す
  await userEvent.type(screen.getByLabelText(/タイトル/), "a");
  expect(screen.getByLabelText(/タイトル/).getAttribute("aria-invalid")).toBeNull();
});

test("タイトルが 50 文字を超えると、残りの文字数とエラーで伝える", async () => {
  mockApi(asAdmin);
  renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.type(screen.getByLabelText(/タイトル/), "あ".repeat(51));
  expect(screen.getByText("1文字多すぎます")).toBeTruthy();
  await userEvent.type(screen.getByLabelText(/本文/), "本文");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  expect(await screen.findByText("＊タイトルは50文字以内にしてください")).toBeTruthy();
});

/** 作成のあとに移る、できたお知らせの詳細が読む API（作成した本人には既読） */
const createdDetailRoutes = {
  [`GET /api/notifications/${N1}`]: () => Response.json({ ...saved(), read: true }),
};

test("投稿すると、応答の ID で、できたお知らせの詳細へ移り、見出しにフォーカスが移る", async () => {
  const fetchMock = mockApi({
    ...asAdmin,
    ...createdDetailRoutes,
    "POST /api/admin/notifications": () => Response.json(saved(), { status: 201 }),
  });
  const { location } = renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.type(screen.getByLabelText(/タイトル/), "  合宿のお知らせ ");
  await userEvent.type(screen.getByLabelText(/本文/), "3 月に合宿をします。");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  const heading = await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  expect(location()).toBe(`/notifications/${N1}`);
  await waitFor(() => expect(document.activeElement).toBe(heading));
  // スキーマで整えた値を送る
  expect(sentBody(fetchMock, "POST", "/api/admin/notifications")).toEqual({
    title: "合宿のお知らせ",
    body: "3 月に合宿をします。",
  });
});

test("投稿が 429（操作が多すぎる）なら、少し待つよう案内し、入力は残す", async () => {
  mockApi({
    ...asAdmin,
    "POST /api/admin/notifications": () => new Response(null, { status: 429 }),
  });
  renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.type(screen.getByLabelText(/タイトル/), "合宿");
  await userEvent.type(screen.getByLabelText(/本文/), "本文");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  const result = await findResult("お知らせを作成できませんでした");
  expect(describedText(result)).toContain(
    "操作が多すぎます。少し待ってからもう一度お試しください。",
  );
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "合宿");
});

test("編集の保存が 429 なら、少し待つよう案内する", async () => {
  mockApi({
    ...asAdmin,
    [`GET /api/notifications/${N1}`]: () => Response.json({ ...saved(), read: true }),
    [`PATCH /api/admin/notifications/${N1}`]: () => new Response(null, { status: 429 }),
  });
  renderApp(`/admin/notifications/${N1}/edit`);
  await screen.findByLabelText(/タイトル/);
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  const result = await findResult("お知らせを更新できませんでした");
  expect(describedText(result)).toContain(
    "操作が多すぎます。少し待ってからもう一度お試しください。",
  );
});

test("API が返した項目のエラー（400）を、同じ形で項目の下に出す", async () => {
  mockApi({
    ...asAdmin,
    "POST /api/admin/notifications": () =>
      Response.json(
        {
          ok: false,
          error: "invalid_input",
          issues: [{ path: ["body"], message: "本文に使えない文字が含まれています" }],
        },
        { status: 400 },
      ),
  });
  renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.type(screen.getByLabelText(/タイトル/), "合宿");
  await userEvent.type(screen.getByLabelText(/本文/), "本文");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  await findResult("お知らせを作成できませんでした");
  expect(screen.getByText("＊本文に使えない文字が含まれています")).toBeTruthy();
});

test("投稿の応答を待つあいだは「投稿中…」にし、もう一度押しても送らない。401 ならログインし直す案内を出す", async () => {
  const pending = deferred<Response>();
  const fetchMock = mockApi({ ...asAdmin, "POST /api/admin/notifications": () => pending.promise });
  renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.type(screen.getByLabelText(/タイトル/), "合宿");
  await userEvent.type(screen.getByLabelText(/本文/), "本文");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  const button = screen.getByRole("button", { name: "投稿中…" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await userEvent.click(button);
  expect(callsTo(fetchMock, "/api/admin/notifications")).toHaveLength(1);

  await act(async () => pending.resolve(new Response(null, { status: 401 })));
  const result = await findResult("ログインの期限が切れました");
  expect(describedText(result)).toContain("入力した内容は消えます");
});

test("編集は、いまの内容を読み込んで入れ、読み込んだお知らせの ID に PATCH を送る", async () => {
  const fetchMock = mockApi({
    ...asAdmin,
    [`GET /api/notifications/${N1}`]: () => Response.json({ ...saved(), read: false }),
    [`PATCH /api/admin/notifications/${N1}`]: () =>
      Response.json(saved({ title: "合宿のお知らせ（変更）" })),
  });
  renderApp(`/admin/notifications/${N1}/edit`);
  const title = await screen.findByLabelText(/タイトル/);
  expect(screen.getByRole("heading", { level: 1, name: "お知らせを編集" })).toBeTruthy();
  expect(title).toHaveProperty("value", "合宿のお知らせ");
  expect(screen.getByLabelText(/本文/)).toHaveProperty("value", "3 月に合宿をします。");
  // 読み込んでも既読にはしない
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(0);

  await userEvent.type(title, "（変更）");
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  const result = await findResult("お知らせを更新しました");
  expect(describedText(result)).toContain("「合宿のお知らせ（変更）」を更新しました。");
  expect(within(result).getByRole("link", { name: "お知らせを見る" }).getAttribute("href")).toBe(
    `/notifications/${N1}`,
  );
  expect(sentBody(fetchMock, "PATCH", `/api/admin/notifications/${N1}`)).toEqual({
    title: "合宿のお知らせ（変更）",
    body: "3 月に合宿をします。",
  });
  // 保存した内容はそのまま残す
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "合宿のお知らせ（変更）");
});

test("編集で、保存していない入力があるときに「戻る」を押すと、消えてよいかを確かめる", async () => {
  mockApi({
    ...asAdmin,
    [`GET /api/notifications/${N1}`]: () => Response.json({ ...saved(), read: true }),
  });
  renderApp(`/admin/notifications/${N1}/edit`);
  const title = await screen.findByLabelText(/タイトル/);
  await userEvent.type(title, "!");
  await userEvent.click(screen.getByRole("button", { name: "戻る" }));
  expect(
    screen.getByRole("group", {
      name: "入力した内容は保存されていません。ページを移ると消えますが、よろしいですか？",
    }),
  ).toBeTruthy();
});

test("編集の保存が 404 なら（ほかの運営が削除していた）、そのことを伝える", async () => {
  mockApi({
    ...asAdmin,
    [`GET /api/notifications/${N1}`]: () => Response.json({ ...saved(), read: true }),
    [`PATCH /api/admin/notifications/${N1}`]: () => new Response(null, { status: 404 }),
  });
  renderApp(`/admin/notifications/${N1}/edit`);
  await screen.findByLabelText(/タイトル/);
  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  const result = await findResult("お知らせを更新できませんでした");
  expect(describedText(result)).toContain("削除された可能性があります");
});

test("編集するお知らせがない（404）・ID の形でないときは「見つかりません」を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    ...asAdmin,
    [`GET /api/notifications/${N1}`]: () => new Response(null, { status: 404 }),
  });
  const { navigate } = renderApp(`/admin/notifications/${N1}/edit`);
  expect(
    await screen.findByRole("heading", { level: 1, name: "お知らせが見つかりません" }),
  ).toBeTruthy();

  await act(() => navigate("/admin/notifications/bad.id/edit"));
  expect(
    await screen.findByRole("heading", { level: 1, name: "お知らせが見つかりません" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "運営画面のホームへ戻る" })).toBeTruthy();
});

test("同じ描画のうちに投稿が 2 回押されても、1 回しか送らない", async () => {
  const pending = deferred<Response>();
  const fetchMock = mockApi({
    ...asAdmin,
    ...createdDetailRoutes,
    "POST /api/admin/notifications": () => pending.promise,
  });
  renderApp("/admin/notifications/new");
  await screen.findByRole("heading", { level: 1, name: "お知らせを作成" });
  await userEvent.type(screen.getByLabelText(/タイトル/), "合宿");
  await userEvent.type(screen.getByLabelText(/本文/), "本文");
  const button = screen.getByRole("button", { name: "投稿" });
  // 2 回目の押下は、1 回目の state の反映（「投稿中…」）より前に届く
  act(() => {
    fireEvent.click(button);
    fireEvent.click(button);
  });
  expect(callsTo(fetchMock, "/api/admin/notifications")).toHaveLength(1);
  await act(async () => pending.resolve(Response.json(saved(), { status: 201 })));
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
});
