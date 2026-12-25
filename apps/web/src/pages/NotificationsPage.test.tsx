import type { NotificationItem } from "@app/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { UNREAD_COUNT_KEY, callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { T1, taskDetail } from "../../test/tasks";
import { spokenText, visibleText } from "../../test/text";

// お知らせの一覧（#61）。未読の印、押すと既読、すべて既読、もっと見る、0 件

const N1 = "00000000-0000-4000-8000-0000000000c1";
const N2 = "00000000-0000-4000-8000-0000000000c2";
const N3 = "00000000-0000-4000-8000-0000000000c3";

function item(overrides: Partial<NotificationItem> = {}): NotificationItem {
  return {
    id: N1,
    kind: "approved",
    title: "部室の掃除",
    points: 10,
    taskId: T1,
    createdAt: "2026-12-19T09:05:00.000Z",
    read: false,
    ...overrides,
  };
}

/** タスクの詳細へ移ったときに読む API */
const taskRoutes = { [`GET /api/tasks/${T1}`]: () => Response.json(taskDetail()) };

function list() {
  return screen.getByRole("list", { name: "お知らせの一覧" });
}

function rows() {
  return within(list()).getAllByRole("listitem");
}

test("種類ごとの見出しの文を、新しい順に出す。点数は見える文字と読み上げで分ける", async () => {
  mockApi({
    "GET /api/notifications": () =>
      Response.json({
        items: [
          item({
            id: "a1",
            kind: "announcement",
            title: "合宿のお知らせ",
            points: null,
            taskId: null,
          }),
          item({ id: "a2", kind: "task_published", points: 30 }),
          item({ id: "a3", kind: "approved", points: 10 }),
          item({ id: "a4", kind: "rejected", points: null }),
          item({ id: "a5", kind: "removed", points: null }),
          item({ id: "a6", kind: "reversed", points: -10 }),
          item({ id: "a7", kind: "encounter_granted", title: "もも", points: 10, taskId: null }),
          item({ id: "a8", kind: "returned", points: null }),
          // title は使わず、固定の文を出す
          item({ id: "a9", kind: "admin_granted", title: "x", points: null, taskId: null }),
        ],
        nextCursor: null,
      }),
  });
  renderApp("/notifications");
  await screen.findByRole("list", { name: "お知らせの一覧" });

  const expected = [
    "合宿のお知らせ",
    "新しいタスク『部室の掃除』が公開されました（30pt）",
    "『部室の掃除』が承認されました（+10pt）",
    "『部室の掃除』は非承認になりました",
    "『部室の掃除』の参加から外されました",
    "『部室の掃除』の承認が取り消されました（−10pt）",
    "もも さんと会いました（+10pt）",
    "『部室の掃除』の判定の依頼が差し戻されました",
    "運営になりました",
  ];
  expect(rows()).toHaveLength(expected.length);
  rows().forEach((row, index) => expect(visibleText(row)).toContain(expected[index]));
  // 読み上げでは、記号ではなく言葉で点数を伝える
  expect(spokenText(rows()[5])).toContain("（マイナス10ポイント）");
  expect(spokenText(rows()[2])).toContain("（プラス10ポイント）");
  expect(spokenText(rows()[6])).toContain("もも さんと会いました（プラス10ポイント）");
  // 種類のラベル
  expect(visibleText(rows()[6])).toContain("出会い");
  expect(visibleText(rows()[8]).startsWith("運営")).toBe(true);
  // 押した先: 手で書いたお知らせは詳細、出会いの付与はマイページ（獲得の履歴）、運営になったは運営の画面、それ以外はタスクの詳細
  expect(within(rows()[0]!).getByRole("link").getAttribute("href")).toBe("/notifications/a1");
  expect(within(rows()[2]!).getByRole("link").getAttribute("href")).toBe(`/tasks/${T1}`);
  expect(within(rows()[6]!).getByRole("link").getAttribute("href")).toBe("/me");
  expect(within(rows()[8]!).getByRole("link").getAttribute("href")).toBe("/admin");
});

const adminGranted = (overrides: Partial<NotificationItem> = {}) =>
  item({
    kind: "admin_granted",
    title: "運営になりました",
    points: null,
    taskId: null,
    ...overrides,
  });

test("運営になった通知が届いていたら、ログイン中の人を 1 回だけ読み直し、「運営画面へ」を出す", async () => {
  let isAdmin = false;
  const fetchMock = mockApi({
    "GET /api/auth/me": () => {
      const user = { ...me, isAdmin };
      isAdmin = true;
      return Response.json({ user });
    },
    "GET /api/notifications": () => Response.json({ items: [adminGranted()], nextCursor: null }),
  });
  renderApp("/notifications");
  // 読み直すあいだも、一覧は出したまま（確認中の表示に戻さない）
  const row = await screen.findByRole("link", { name: /運営になりました/ });
  expect(await screen.findByRole("link", { name: "運営画面へ" })).toBeTruthy();
  expect(row.isConnected).toBe(true);
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2);
});

test("運営から外された人に前の通知が残っていても、読み直すのは 1 回だけ。続きを足しても増えない", async () => {
  const fetchMock = mockApi({
    "GET /api/notifications": (url) =>
      Response.json(
        url.searchParams.has("cursor")
          ? { items: [adminGranted({ id: N2 })], nextCursor: null }
          : { items: [adminGranted()], nextCursor: "5" },
      ),
  });
  renderApp("/notifications");
  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  await waitFor(() => expect(rows()).toHaveLength(2));
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(2);
  expect(screen.queryByRole("link", { name: "運営画面へ" })).toBeNull();
});

test("すでに運営だと分かっているか、運営になった通知がなければ、読み直さない", async () => {
  const fetchMock = mockApi({
    "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }),
    "GET /api/notifications": () => Response.json({ items: [adminGranted()], nextCursor: null }),
  });
  const { unmount } = renderApp("/notifications");
  await screen.findByRole("list", { name: "お知らせの一覧" });
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(1);
  unmount();

  const memberMock = mockApi({
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
  });
  renderApp("/notifications");
  await screen.findByRole("list", { name: "お知らせの一覧" });
  expect(callsTo(memberMock, "/api/auth/me")).toHaveLength(1);
});

test("読み直しの応答が届く前に運営になった通知を押しても、届けば運営の画面が出る", async () => {
  const waiting: ((response: Response) => void)[] = [];
  let first = true;
  mockApi({
    "GET /api/auth/me": () => {
      if (first) {
        first = false;
        return Response.json({ user: me });
      }
      return new Promise<Response>((resolve) => waiting.push(resolve));
    },
    "GET /api/notifications": () => Response.json({ items: [adminGranted()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => Response.json({ ok: true }),
  });
  const { location } = renderApp("/notifications");
  await userEvent.click(await screen.findByRole("link", { name: /運営になりました/ }));
  expect(location()).toBe("/admin");
  expect(await screen.findByText("読み込み中…")).toBeTruthy();
  // 移った先の RequireAdmin は、一覧が始めた読み直しの応答を一緒に待つ（重ねて送らない）
  expect(waiting).toHaveLength(1);

  const admin = () => Response.json({ user: { ...me, isAdmin: true } });
  await act(async () => waiting.forEach((resolve) => resolve(admin())));
  const heading = await screen.findByRole("heading", { level: 1, name: "運営画面" });
  expect(document.activeElement).toBe(heading);
  expect(location()).toBe("/admin");
});

test("未読の行は、色だけでなく「未読」の言葉でも示し、読み上げでも伝わる", async () => {
  mockApi({
    "GET /api/notifications": () =>
      Response.json({
        items: [item({ id: N1, read: false }), item({ id: N2, read: true })],
        nextCursor: null,
      }),
  });
  renderApp("/notifications");
  await screen.findByRole("list", { name: "お知らせの一覧" });
  const [unread, read] = rows();
  expect(within(unread!).getByRole("link", { name: /未読/ })).toBeTruthy();
  expect(within(read!).queryByText("未読")).toBeNull();
  // 種類のラベルと日時（日本時間）も行に入る
  expect(spokenText(unread)).toContain("承認");
  expect(spokenText(unread)).toContain("2026年12月19日 18:05");
});

test("0 件なら「お知らせはまだありません。」を出し、「すべて既読にする」は出さない", async () => {
  mockApi({ "GET /api/notifications": () => Response.json({ items: [], nextCursor: null }) });
  renderApp("/notifications");
  expect(await screen.findByText("お知らせはまだありません。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "すべて既読にする" })).toBeNull();
});

test("未読の行を押すと、既読の応答を待たずに押した先へ移り、ベルの数字をその場で 1 減らす", async () => {
  const read = deferred<Response>();
  const fetchMock = mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 3 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => read.promise,
  });
  const { location } = renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });

  await userEvent.click(within(list()).getByRole("link"));
  expect(location()).toBe(`/tasks/${T1}`);
  expect(await screen.findByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(1);

  // 送信中は件数を取り直さない（引いた数字を古い数字で戻さない）。終わったら取り直す
  const before = callsTo(fetchMock, "/api/notifications/unread-count").length;
  await act(async () => read.resolve(Response.json({ ok: true })));
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/notifications/unread-count").length).toBe(before + 1),
  );
});

test("既読の行を押しても、数字は減らさず、既読の送信もしない", async () => {
  const fetchMock = mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 3 }),
    "GET /api/notifications": () =>
      Response.json({ items: [item({ read: true })], nextCursor: null }),
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  expect(screen.getByRole("link", { name: "お知らせ（未読 3 件）" })).toBeTruthy();
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(0);
});

test("既読にできた行は、一覧に戻ったときに API が古い未読を返しても、未読の印を出さない", async () => {
  mockApi({
    ...taskRoutes,
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => Response.json({ ok: true }),
  });
  const { back } = renderApp("/notifications");
  await screen.findByRole("list", { name: "お知らせの一覧" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });

  await act(() => back());
  await screen.findByRole("list", { name: "お知らせの一覧" });
  expect(within(list()).queryByText("未読")).toBeNull();
});

test("既読の送信が失敗したら、未読の印を戻す（もう一度押せば送り直せる）", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchMock = mockApi({
    ...taskRoutes,
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => new Response(null, { status: 500 }),
  });
  const { back } = renderApp("/notifications");
  await screen.findByRole("list", { name: "お知らせの一覧" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  await waitFor(() => expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(1));

  await act(() => back());
  await screen.findByRole("list", { name: "お知らせの一覧" });
  await waitFor(() => expect(within(list()).getByText("未読")).toBeTruthy());

  await userEvent.click(within(list()).getByRole("link"));
  await waitFor(() => expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(2));
});

test("既読の操作より前に送った件数の応答が遅れて届いても、引いた数字を戻さない", async () => {
  const slowCount = deferred<Response>();
  let countCalls = 0;
  const read = deferred<Response>();
  mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => {
      countCalls++;
      return countCalls === 1 ? Response.json({ count: 3 }) : slowCount.promise;
    },
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => read.promise,
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });
  // タブが見える状態に戻って件数を取り直している途中に、行を押す
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() => expect(countCalls).toBe(2));
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });

  await act(async () => slowCount.resolve(Response.json({ count: 3 })));
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();
});

test("件数が上限（100 件以上）のときは、行を押しても数字を引かない", async () => {
  mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 100 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => deferred<Response>().promise,
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 100 件以上）" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  expect(screen.getByRole("link", { name: "お知らせ（未読 100 件以上）" })).toBeTruthy();
});

test("「すべて既読にする」は、いま出ている行をすべて既読の表示にし、数字を 0 にする。そのあと足した行は API に従う", async () => {
  let unread = 3;
  const fetchMock = mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: unread }),
    "GET /api/notifications": (url) =>
      url.searchParams.get("cursor") === null
        ? Response.json({ items: [item({ id: N1 }), item({ id: N2 })], nextCursor: "5" })
        : Response.json({ items: [item({ id: N3, read: false })], nextCursor: null }),
    "POST /api/notifications/read-all": () => {
      unread = 0;
      return Response.json({ ok: true });
    },
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });

  await userEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
  // ボタンが消えるので、結果の表示へフォーカスを移す
  await findResult("すべて既読にしました");
  expect(within(list()).queryByText("未読")).toBeNull();
  expect(screen.getByRole("link", { name: "お知らせ" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "すべて既読にする" })).toBeNull();
  expect(callsTo(fetchMock, "/api/notifications/read-all")).toHaveLength(1);

  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(() => expect(rows()).toHaveLength(3));
  expect(within(rows()[2]!).getByText("未読")).toBeTruthy();
});

test("「すべて既読にする」が失敗したら、エラーを出して表示を戻す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const pending = deferred<Response>();
  mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 1 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    "POST /api/notifications/read-all": () => pending.promise,
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 1 件）" });

  await userEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
  // 応答待ちのあいだは、押したボタンを残したまま「送信中…」にする
  const button = screen.getByRole("button", { name: "送信中…" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  await act(async () => pending.resolve(new Response(null, { status: 500 })));

  const result = await findResult("すべて既読にできませんでした");
  expect(describedText(result)).toContain("処理に失敗しました。もう一度お試しください。");
  expect(within(list()).getByText("未読")).toBeTruthy();
  expect(await screen.findByRole("link", { name: "お知らせ（未読 1 件）" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "すべて既読にする" })).toBeTruthy();
});

test("「すべて既読にする」が 401 なら、ログインし直す案内を出す", async () => {
  mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 1 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    "POST /api/notifications/read-all": () => new Response(null, { status: 401 }),
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 1 件）" });
  await userEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
  await findResult("ログインの期限が切れました");
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
});

test("行が全部既読でも、未読の件数があれば「すべて既読にする」を出す（まだ読み込んでいない行に未読がある）", async () => {
  mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 2 }),
    "GET /api/notifications": () =>
      Response.json({ items: [item({ read: true })], nextCursor: "9" }),
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });
  expect(screen.getByRole("button", { name: "すべて既読にする" })).toBeTruthy();
});

test("読み込みに失敗したら、やり直しを出す。401 ならログインし直す案内にする", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({ "GET /api/notifications": () => new Response(null, { status: 401 }) });
  renderApp("/notifications");
  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1, name: "お知らせ" })).toBeTruthy();
});

test("ログイン中の人が替わったら、前の人の数字と既読にした通知を捨てて、件数を取り直す", async () => {
  let user = me;
  const other = { ...me, id: "00000000-0000-4000-8000-0000000000f1", name: "別の人" };
  const fetchMock = mockApi({
    ...taskRoutes,
    "GET /api/auth/me": () => Response.json({ user }),
    [UNREAD_COUNT_KEY]: () => Response.json({ count: user === me ? 3 : 7 }),
    // API はいつも「未読」と答える（前の人がこの画面で既読にした印だけが、未読の印を消している状態にする）
    "GET /api/notifications": (url) =>
      url.searchParams.get("cursor") === null
        ? Response.json({ items: [item()], nextCursor: "5" })
        : new Response(null, { status: 401 }),
    [`POST /api/notifications/${N1}/read`]: () => Response.json({ ok: true }),
  });
  const { back } = renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  await act(() => back());
  await screen.findByRole("list", { name: "お知らせの一覧" });
  expect(within(list()).queryByText("未読")).toBeNull();

  // 続きが 401 になり、ログインし直したら別の人だった
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  user = other;
  await userEvent.click(await screen.findByRole("button", { name: "ログインし直す" }));
  expect(await screen.findByRole("link", { name: "お知らせ（未読 7 件）" })).toBeTruthy();
  await waitFor(() => expect(within(list()).getByText("未読")).toBeTruthy());
  expect(callsTo(fetchMock, "/api/notifications/unread-count").length).toBeGreaterThan(1);
});

test("続けて既読にした 2 件の送信が逆の順に終わっても、先に終わった方では取り直さず、両方終わってから取り直す", async () => {
  let server = 2;
  const readA = deferred<Response>();
  const readB = deferred<Response>();
  const fetchMock = mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: server }),
    "GET /api/notifications": () =>
      Response.json({ items: [item({ id: N1 }), item({ id: N2 })], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => readA.promise,
    [`POST /api/notifications/${N2}/read`]: () => readB.promise,
  });
  const { back } = renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });
  await userEvent.click(within(rows()[0]!).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  await act(() => back());
  await screen.findByRole("list", { name: "お知らせの一覧" });
  await userEvent.click(within(rows()[1]!).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  expect(await screen.findByRole("link", { name: "お知らせ" })).toBeTruthy();
  const before = callsTo(fetchMock, "/api/notifications/unread-count").length;

  // B だけが終わった時点のサーバーは「A がまだ未読」。ここで取り直すと、引いた 0 が 1 に戻ってしまう
  server = 1;
  await act(async () => readB.resolve(Response.json({ ok: true })));
  await new Promise((r) => setTimeout(r, 0));
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(before);
  expect(screen.getByRole("link", { name: "お知らせ" })).toBeTruthy();

  server = 0;
  await act(async () => readA.resolve(Response.json({ ok: true })));
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(before + 1),
  );
  expect(screen.getByRole("link", { name: "お知らせ" })).toBeTruthy();
});

test("既読の送信が応答しないあいだは取り直さず、期限が切れたら失敗として外し、取り直す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  // 期限（AbortSignal.timeout）を、テストから切れさせられる signal に差し替える
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const fetchMock = mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 3 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    // 応答を返さない
    [`POST /api/notifications/${N1}/read`]: () => new Promise<Response>(() => {}),
  });
  const { back } = renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  await act(() => back());
  await screen.findByRole("list", { name: "お知らせの一覧" });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  // 最初の 1 回だけ。ページの移動とタブへの復帰では取り直していない
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(1);
  expect(screen.getByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();

  await act(async () => timeout.abort(new DOMException("期限切れ", "TimeoutError")));
  expect(await screen.findByRole("link", { name: "お知らせ（未読 3 件）" })).toBeTruthy();
  expect(within(list()).getByText("未読")).toBeTruthy();
  expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(2);

  // 解放されたので、以後はふだんどおり取り直す
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(3),
  );
});

test("「すべて既読」に成功したあと、既読の表示になった行を押しても、そのあいだに届いた別の未読を減らさない", async () => {
  let server = 3;
  const fetchMock = mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: server }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    "POST /api/notifications/read-all": () => {
      server = 0;
      return Response.json({ ok: true });
    },
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 3 件）" });
  await userEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
  await findResult("すべて既読にしました");
  await screen.findByRole("link", { name: "お知らせ" });

  // 別の未読が 1 件届いた
  server = 1;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await screen.findByRole("link", { name: "お知らせ（未読 1 件）" });

  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  expect(screen.getByRole("link", { name: "お知らせ（未読 1 件）" })).toBeTruthy();
  expect(callsTo(fetchMock, `/api/notifications/${N1}/read`)).toHaveLength(0);
});

test("「すべて既読」の 1 回目に成功し、2 回目に失敗したら、1 回目で既読にした行は既読のまま残す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let server = 2;
  let readAll = 0;
  mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: server }),
    "GET /api/notifications": () =>
      Response.json({ items: [item({ id: N1 }), item({ id: N2 })], nextCursor: null }),
    "POST /api/notifications/read-all": () => {
      readAll++;
      if (readAll === 1) {
        server = 0;
        return Response.json({ ok: true });
      }
      return new Response(null, { status: 500 });
    },
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });
  await userEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
  await findResult("すべて既読にしました");

  // 新しい通知が届き、ボタンがまた出る
  server = 1;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await userEvent.click(await screen.findByRole("button", { name: "すべて既読にする" }));
  await findResult("すべて既読にできませんでした");
  expect(within(list()).queryByText("未読")).toBeNull();
});

test("同じ人がログインし直したら、前のセッションで送った既読の応答（401）で数字を 0 にしない", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let server = 3;
  let listResponse: () => Response = () => new Response(null, { status: 401 });
  const oldRead = deferred<Response>();
  mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: server }),
    [`GET /api/notifications/${N1}`]: () =>
      Response.json({
        id: N1,
        title: "合宿のお知らせ",
        body: "本文",
        createdAt: "2026-12-19T09:05:00.000Z",
        updatedAt: "2026-12-19T09:05:00.000Z",
        read: false,
      }),
    [`POST /api/notifications/${N1}/read`]: () => oldRead.promise,
    "GET /api/notifications": () => listResponse(),
  });
  const { navigate } = renderApp(`/notifications/${N1}`);
  await screen.findByRole("heading", { level: 1, name: "合宿のお知らせ" });
  // 詳細を開いて既読を送ったまま、一覧が 401 になり、同じ人でログインし直す
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });
  await act(() => navigate("/notifications"));
  server = 5;
  listResponse = () => Response.json({ items: [], nextCursor: null });
  await userEvent.click(await screen.findByRole("button", { name: "ログインし直す" }));
  await screen.findByText("お知らせはまだありません。");
  expect(await screen.findByRole("link", { name: "お知らせ（未読 5 件）" })).toBeTruthy();

  // 前のセッションの既読の応答が、いまごろ 401 で届く
  await act(async () => oldRead.resolve(new Response(null, { status: 401 })));
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByRole("link", { name: "お知らせ（未読 5 件）" })).toBeTruthy();
});

test("「すべて既読にする」が 429（操作が多すぎる）なら、少し待つよう案内して、表示を戻す", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 1 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    "POST /api/notifications/read-all": () => new Response(null, { status: 429 }),
  });
  renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 1 件）" });
  await userEvent.click(screen.getByRole("button", { name: "すべて既読にする" }));
  const result = await findResult("すべて既読にできませんでした");
  expect(describedText(result)).toContain(
    "操作が多すぎます。少し待ってからもう一度お試しください。",
  );
  expect(within(list()).getByText("未読")).toBeTruthy();
  expect(await screen.findByRole("link", { name: "お知らせ（未読 1 件）" })).toBeTruthy();
  expect(consoleError.mock.calls.flat().join(" ")).not.toContain("すべて既読にできませんでした");
});

test("1 件の既読が 429 なら、画面に結果は出さず、未読の印を戻して件数を取り直す（記録もしない）", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchMock = mockApi({
    ...taskRoutes,
    [UNREAD_COUNT_KEY]: () => Response.json({ count: 2 }),
    "GET /api/notifications": () => Response.json({ items: [item()], nextCursor: null }),
    [`POST /api/notifications/${N1}/read`]: () => new Response(null, { status: 429 }),
  });
  const { back } = renderApp("/notifications");
  await screen.findByRole("link", { name: "お知らせ（未読 2 件）" });
  await userEvent.click(within(list()).getByRole("link"));
  await screen.findByRole("heading", { level: 1, name: "部室の掃除" });
  expect(await screen.findByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/notifications/unread-count")).toHaveLength(2),
  );
  await act(() => back());
  await screen.findByRole("list", { name: "お知らせの一覧" });
  expect(within(list()).getByText("未読")).toBeTruthy();
  expect(consoleError.mock.calls.flat().join(" ")).not.toContain("既読にできませんでした");
});
