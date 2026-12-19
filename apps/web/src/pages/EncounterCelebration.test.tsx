import type {
  EncounterGrant,
  EncounterGrantsResponse,
  PublicUser,
  TimelineItem,
  TimelineResponse,
} from "@app/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vitest";
import {
  UNREAD_COUNT_KEY,
  callsTo,
  deferred,
  me,
  mockApi,
  publicUser,
  renderApp,
} from "../../test/fake-api";
import { visibleText } from "../../test/text";
import { encounterSeenKey } from "./EncounterCelebration";

// ホーム（/）の、出会いのポイントのお祝いのカード。
// 5 秒おきの読み直しは、タブを裏に回して戻す（戻ったらすぐ読む）ことで、タイマーを待たずに起こす。

const KEY = encounterSeenKey(me.id);

afterEach(() => {
  window.localStorage.clear();
});

function grant(
  id: string,
  peer: PublicUser,
  createdAt = "2026-12-19T09:30:00.000Z",
): EncounterGrant {
  return { id, peer, points: 10, createdAt, cursor: `${createdAt}_${id}` };
}

const ringo = publicUser("u-ringo", "りんご");
const mikan = publicUser("u-mikan", "みかん");
const momo = publicUser("u-momo", "もも");
const nashi = publicUser("u-nashi", "なし");

/** ホームのほかの API と、お祝いの API。grants.current は呼ばれた時点の値を返す */
function serve(grants: { current: EncounterGrantsResponse | (() => Promise<Response>) }) {
  return {
    "GET /api/timeline": () => Response.json({ items: [], nextCursor: null }),
    "GET /api/ranking": () =>
      Response.json({
        period: "week",
        weekStart: "2026-12-13T15:00:00.000Z",
        nextWeekStart: "2026-12-20T15:00:00.000Z",
        entries: [],
        truncated: false,
        me: { rank: null, points: 0 },
      }),
    "GET /api/me/encounter-grants": () => {
      const current = grants.current;
      return typeof current === "function" ? current() : Response.json(current);
    },
  };
}

/** タブを裏に回してから戻す。戻ったらお祝いをすぐ聞き直す */
function returnToTab() {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  visibility.mockReturnValue("visible");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** ページの見出し（ホームでは画面に出さず、読み上げとタブの名前にだけ使う h1）。カードが消えたときのフォーカスの移り先 */
const pageTitle = () => screen.getByRole("heading", { level: 1, name: "ホーム" });

/** みんなの獲得と今週のランキングを、それぞれ何回読んだか */
function refreshCounts(fetchMock: ReturnType<typeof mockApi>) {
  return ["/api/timeline", "/api/ranking"].map((path) => callsTo(fetchMock, path).length);
}

/** お祝いのカードの通知（role="status"）。見出しの文で探す */
async function findCelebration() {
  const title = await screen.findByRole("heading", { name: "出会いのポイントが届きました" });
  const status = title.closest("[role=status]");
  if (!(status instanceof HTMLElement)) throw new Error("お祝いの通知がありません");
  return status;
}

test("届いた出会いのポイントを、相手の名前と合計の点数で知らせる。閉じるボタンは通知の外に置く", async () => {
  mockApi(serve({ current: { items: [grant("g1", ringo), grant("g2", mikan)], hasMore: false } }));
  renderApp("/");

  const status = await findCelebration();
  expect(within(status).getByText("りんご さん、みかん さんと会いました")).toBeTruthy();
  expect(within(status).getByText("+20pt")).toBeTruthy();
  // ボタンまで通知として読まれないよう、通知の外に置く
  expect(within(status).queryByRole("button")).toBeNull();
  expect(screen.getByRole("button", { name: "閉じる" })).toBeTruthy();
  // 出ても、フォーカスは動かさない
  expect(document.activeElement).toBe(document.body);
});

test("相手が 1 人ならその人の名前だけ、4 人以上なら 2 人とほかの人数にまとめる。同じ人は 1 人と数える", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  mockApi(serve(grants));
  renderApp("/");

  const status = await findCelebration();
  expect(within(status).getByText("りんご さんと会いました")).toBeTruthy();
  expect(within(status).getByText("+10pt")).toBeTruthy();

  grants.current = {
    items: [
      grant("g1", ringo),
      grant("g2", mikan),
      grant("g3", ringo, "2026-12-19T09:31:00.000Z"),
      grant("g4", momo, "2026-12-19T09:32:00.000Z"),
      grant("g5", nashi, "2026-12-19T09:33:00.000Z"),
    ],
    hasMore: false,
  };
  returnToTab();
  expect(
    await within(status).findByText("りんご さん、みかん さん、ほか 2 人と会いました"),
  ).toBeTruthy();
  // 点数は、同じ人の分も含めた合計
  expect(within(status).getByText("+50pt")).toBeTruthy();
});

test("お祝いがなければカードを出さない。通知の場所は先に置いておき、届いたら中身だけを変える", async () => {
  const grants: { current: EncounterGrantsResponse } = { current: { items: [], hasMore: false } };
  mockApi(serve(grants));
  renderApp("/");

  // 読み込みがすべて終わると、空の通知の場所だけが残る（読み込み中の表示も role="status" なので、終わるのを待つ）
  await screen.findByText("今週はまだ、ポイントを獲得した人がいません。");
  await screen.findByText(/まだ、だれもポイントを獲得していません。/);
  await waitFor(() => expect(screen.queryByText("読み込み中…")).toBeNull());
  const empty = screen.getAllByRole("status").filter((el) => el.textContent === "");
  expect(empty).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();

  grants.current = { items: [grant("g1", ringo)], hasMore: false };
  returnToTab();
  // 出た瞬間に囲みごと差し込むと読まれないことがあるので、同じ要素の中身が変わる
  expect(await findCelebration()).toBe(empty[0]);
});

test("閉じると、最後の行の位置をユーザーごとのキーで覚え、次からはそれより後だけを聞く。フォーカスはページの見出しへ移す", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: {
      items: [grant("g1", ringo), grant("g2", mikan, "2026-12-19T09:40:00.000Z")],
      hasMore: false,
    },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");

  await findCelebration();
  // 覚えていない（初めて開いた）ときは after を付けない。サーバーが 24 時間前から後を返す
  expect(callsTo(fetchMock, "/api/me/encounter-grants")[0]!.searchParams.has("after")).toBe(false);

  grants.current = { items: [], hasMore: false };
  await userEvent.click(screen.getByRole("button", { name: "閉じる" }));

  expect(window.localStorage.getItem(KEY)).toBe("2026-12-19T09:40:00.000Z_g2");
  expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull();
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/me/encounter-grants").at(-1)!.searchParams.get("after")).toBe(
      "2026-12-19T09:40:00.000Z_g2",
    ),
  );
  // 押したボタンが消えても、フォーカスは body に落とさず、ページの見出し（画面には出さない h1）へ移す
  await waitFor(() => expect(document.activeElement).toBe(pageTitle()));
});

test("閉じる前に始めた問い合わせの応答が遅れて届いても、閉じたカードを出し直さない", async () => {
  const late = deferred<Response>();
  const grants: { current: EncounterGrantsResponse | (() => Promise<Response>) } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  mockApi(serve(grants));
  renderApp("/");
  await findCelebration();

  // 5 秒後の問い合わせが応答を待っているあいだに、閉じる
  grants.current = () => late.promise;
  returnToTab();
  grants.current = { items: [], hasMore: false };
  await userEvent.click(screen.getByRole("button", { name: "閉じる" }));

  late.resolve(Response.json({ items: [grant("g1", ringo)], hasMore: false }));
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull();
});

test("覚えた位置があれば after に付けて聞く。形の合わない値は覚えていないものとして扱う", async () => {
  window.localStorage.setItem(KEY, "2026-12-18T00:00:00.000Z_g0");
  const fetchMock = mockApi(serve({ current: { items: [], hasMore: false } }));
  const { unmount } = renderApp("/");
  await waitFor(() => expect(callsTo(fetchMock, "/api/me/encounter-grants")).toHaveLength(1));
  expect(callsTo(fetchMock, "/api/me/encounter-grants")[0]!.searchParams.get("after")).toBe(
    "2026-12-18T00:00:00.000Z_g0",
  );
  unmount();

  // 形の合わない値を付けると API が毎回 400 を返し、お祝いがずっと出なくなるので、付けない
  window.localStorage.setItem(KEY, "こわれた値");
  const second = mockApi(serve({ current: { items: [], hasMore: false } }));
  renderApp("/");
  await waitFor(() => expect(callsTo(second, "/api/me/encounter-grants")).toHaveLength(1));
  expect(callsTo(second, "/api/me/encounter-grants")[0]!.searchParams.has("after")).toBe(false);
});

test("いま出していない行が届いたときだけ、みんなの獲得と今週のランキングを読み直す", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");
  const status = await findCelebration();

  const counts = () => refreshCounts(fetchMock);
  // 開いたときの 1 回と、カードに出していない行が届いたときの 1 回
  await waitFor(() => expect(counts()).toEqual([2, 2]));

  // 閉じるまでは同じ行が返るので、読み直さない
  returnToTab();
  await waitFor(() => expect(callsTo(fetchMock, "/api/me/encounter-grants")).toHaveLength(2));
  await new Promise((r) => setTimeout(r, 0));
  expect(counts()).toEqual([2, 2]);

  // 新しい行が足されたら、文と点数を変え、読み直す
  grants.current = { items: [grant("g1", ringo), grant("g2", mikan)], hasMore: false };
  returnToTab();
  expect(await within(status).findByText("りんご さん、みかん さんと会いました")).toBeTruthy();
  await waitFor(() => expect(counts()).toEqual([3, 3]));
  // ホームは自分の数字（/api/me/summary）を読まない
  expect(callsTo(fetchMock, "/api/me/summary")).toHaveLength(0);
});

test("応答が空になったら（運営が取り消したなど）カードを消す", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  mockApi(serve(grants));
  renderApp("/");
  await findCelebration();

  grants.current = { items: [], hasMore: false };
  returnToTab();
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull(),
  );
  // 利用者が操作していないので、フォーカスは動かさない
  await new Promise((r) => setTimeout(r, 0));
  expect(document.activeElement).toBe(document.body);
});

test("hasMore なら、閉じたあとの次の問い合わせで残りが返り、もう一度カードが出る", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: true },
  };
  mockApi(serve(grants));
  renderApp("/");
  await findCelebration();

  grants.current = { items: [grant("g2", mikan, "2026-12-19T09:40:00.000Z")], hasMore: false };
  await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
  const status = await findCelebration();
  expect(within(status).getByText("みかん さんと会いました")).toBeTruthy();
});

test("ほかのタブで閉じたら（storage イベント）、このタブのカードも消し、その位置より後だけを聞く", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");
  await findCelebration();

  grants.current = { items: [], hasMore: false };
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: KEY, newValue: "2026-12-19T09:30:00.000Z_g1" }),
    );
  });
  expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull();
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/me/encounter-grants").at(-1)!.searchParams.get("after")).toBe(
      "2026-12-19T09:30:00.000Z_g1",
    ),
  );
  // このタブでは操作していないので、フォーカスは動かさない
  expect(document.activeElement).toBe(document.body);
  // ほかの人のキーの変化には反応しない
  const calls = callsTo(fetchMock, "/api/me/encounter-grants").length;
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: encounterSeenKey("someone-else"),
        newValue: "2026-12-19T10:00:00.000Z_g9",
      }),
    );
  });
  await new Promise((r) => setTimeout(r, 0));
  expect(callsTo(fetchMock, "/api/me/encounter-grants")).toHaveLength(calls);
});

test("localStorage が使えなくても、閉じたカードは開いているあいだ出直さない", async () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("使えません");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("使えません");
  });
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");
  await findCelebration();

  grants.current = { items: [], hasMore: false };
  await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
  expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull();
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/me/encounter-grants").at(-1)!.searchParams.get("after")).toBe(
      "2026-12-19T09:30:00.000Z_g1",
    ),
  );
});

/** みんなの獲得の 1 行 */
function timelineItem(id: string, createdAt = "2026-12-19T09:30:00.000Z"): TimelineItem {
  return {
    id,
    user: publicUser(`u-${id}`, `ユーザー${id}`),
    reason: "task",
    taskId: null,
    taskTitle: `タスク${id}`,
    points: 10,
    createdAt,
  };
}

test("お祝いで読み直すあいだも、みんなの獲得とランキングを読み込み中に戻さない", async () => {
  const grants: { current: EncounterGrantsResponse } = { current: { items: [], hasMore: false } };
  const slowTimeline = deferred<Response>();
  const slowRanking = deferred<Response>();
  let timelines = 0;
  let rankings = 0;
  mockApi({
    ...serve(grants),
    "GET /api/timeline": () => {
      timelines += 1;
      if (timelines > 1) return slowTimeline.promise;
      return Response.json({ items: [timelineItem("t1")], nextCursor: null });
    },
    "GET /api/ranking": () => {
      rankings += 1;
      if (rankings > 1) return slowRanking.promise;
      return Response.json({
        period: "week",
        weekStart: "2026-12-13T15:00:00.000Z",
        nextWeekStart: "2026-12-20T15:00:00.000Z",
        entries: [{ rank: 1, user: ringo, points: 35 }],
        truncated: false,
        me: { rank: null, points: 0 },
      });
    },
  });
  renderApp("/");
  const timeline = await screen.findByRole("list", { name: "みんなの獲得" });
  const ranking = await screen.findByRole("list", { name: "今週のランキングの上位" });
  await waitFor(() => expect(screen.queryByText("読み込み中…")).toBeNull());

  grants.current = { items: [grant("g1", ringo)], hasMore: false };
  returnToTab();
  await findCelebration();
  await waitFor(() => expect([timelines, rankings]).toEqual([2, 2]));
  // 応答を待っているあいだも前の内容のまま。読み込み中の表示（role="status"）は出ない
  expect(screen.queryByText("読み込み中…")).toBeNull();
  expect(screen.getByRole("list", { name: "みんなの獲得" })).toBe(timeline);
  expect(screen.getByRole("list", { name: "今週のランキングの上位" })).toBe(ranking);
  expect(visibleText(within(ranking).getByRole("listitem"))).toMatch(/りんご35pt$/);

  // 読み直しに失敗しても、前の内容を残す
  vi.spyOn(console, "error").mockImplementation(() => {});
  const failure = () =>
    Response.json({ ok: false, error: "internal_server_error" }, { status: 500 });
  slowTimeline.resolve(failure());
  slowRanking.resolve(failure());
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByRole("list", { name: "みんなの獲得" })).toBe(timeline);
  expect(within(timeline).getAllByRole("listitem")).toHaveLength(1);
  expect(screen.getByRole("list", { name: "今週のランキングの上位" })).toBe(ranking);
  expect(screen.queryByText("みんなの獲得を読み込めませんでした")).toBeNull();
  expect(screen.queryByText("ランキングを読み込めませんでした。")).toBeNull();
});

test("お祝いで読み直しても、「もっと見る」で足したみんなの獲得の行とフォーカスは残し、新しい行を先頭に足す", async () => {
  const grants: { current: EncounterGrantsResponse } = { current: { items: [], hasMore: false } };
  const firstPage: { current: TimelineResponse } = {
    current: { items: [timelineItem("t2")], nextCursor: "c1" },
  };
  mockApi({
    ...serve(grants),
    "GET /api/timeline": (url) =>
      url.searchParams.has("cursor")
        ? Response.json({
            items: [timelineItem("t1", "2026-12-19T09:00:00.000Z")],
            nextCursor: "c2",
          })
        : Response.json(firstPage.current),
  });
  renderApp("/");
  const more = await screen.findByRole("button", { name: "もっと見る" });
  await userEvent.click(more);
  const list = screen.getByRole("list", { name: "みんなの獲得" });
  await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));
  expect(document.activeElement).toBe(more);

  // 出会いのポイントが届き、みんなの獲得の最初のページに新しい行（t3）が増えた
  firstPage.current = {
    items: [timelineItem("t3", "2026-12-19T10:00:00.000Z"), timelineItem("t2")],
    nextCursor: "c1",
  };
  grants.current = { items: [grant("g1", ringo)], hasMore: false };
  returnToTab();
  await findCelebration();
  await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(3));
  const rows = within(list).getAllByRole("listitem");
  expect(rows.map((row) => within(row).getByRole("link").textContent)).toEqual([
    "ユーザーt3",
    "ユーザーt2",
    "ユーザーt1",
  ]);
  // 同じ一覧・同じボタンのままで、フォーカスも残る
  expect(screen.getByRole("list", { name: "みんなの獲得" })).toBe(list);
  expect(document.activeElement).toBe(more);
});

test("運営の取り消しでお祝いの行が減ったときも、みんなの獲得とランキングを読み直す", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo), grant("g2", mikan)], hasMore: false },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");
  const status = await findCelebration();
  const counts = () => refreshCounts(fetchMock);
  await waitFor(() => expect(counts()).toEqual([2, 2]));

  grants.current = { items: [grant("g1", ringo)], hasMore: false };
  returnToTab();
  expect(await within(status).findByText("りんご さんと会いました")).toBeTruthy();
  await waitFor(() => expect(counts()).toEqual([3, 3]));

  // 全部取り消されてカードが消えたときも読み直す
  grants.current = { items: [], hasMore: false };
  returnToTab();
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull(),
  );
  await waitFor(() => expect(counts()).toEqual([4, 4]));
});

test("閉じた・ほかのタブで閉じたときは、行が返らなくなっても「減った」として読み直さない", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");
  await findCelebration();
  const counts = () => refreshCounts(fetchMock);
  await waitFor(() => expect(counts()).toEqual([2, 2]));

  grants.current = { items: [], hasMore: false };
  await userEvent.click(screen.getByRole("button", { name: "閉じる" }));
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/me/encounter-grants").at(-1)!.searchParams.get("after")).toBe(
      "2026-12-19T09:30:00.000Z_g1",
    ),
  );
  await new Promise((r) => setTimeout(r, 0));
  expect(counts()).toEqual([2, 2]);
});

test("「閉じる」にフォーカスがあるまま、操作以外でカードが消えたら、フォーカスをページの見出しへ移す", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  mockApi(serve(grants));
  renderApp("/");
  await findCelebration();
  const close = screen.getByRole("button", { name: "閉じる" });
  act(() => close.focus());
  expect(document.activeElement).toBe(close);

  // 運営が取り消した
  grants.current = { items: [], hasMore: false };
  returnToTab();
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull(),
  );
  await waitFor(() => expect(document.activeElement).toBe(pageTitle()));
});

test("ほかのタブで閉じてカードが消えたときも、「閉じる」にあったフォーカスはページの見出しへ移す。カードの外にあれば動かさない", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  mockApi(serve(grants));
  renderApp("/");
  await findCelebration();
  act(() => screen.getByRole("button", { name: "閉じる" }).focus());

  grants.current = { items: [], hasMore: false };
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", { key: KEY, newValue: "2026-12-19T09:30:00.000Z_g1" }),
    );
  });
  await waitFor(() => expect(document.activeElement).toBe(pageTitle()));

  // もう一度出たカードが、フォーカスがカードの外（ランキングを見る）にあるまま消えても、フォーカスは動かさない
  grants.current = { items: [grant("g2", mikan, "2026-12-19T09:40:00.000Z")], hasMore: false };
  returnToTab();
  await findCelebration();
  const link = screen.getByRole("link", { name: "ランキングを見る" });
  act(() => link.focus());
  grants.current = { items: [], hasMore: false };
  returnToTab();
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull(),
  );
  await new Promise((r) => setTimeout(r, 0));
  expect(document.activeElement).toBe(link);
});

test("紙吹雪はカードが出るときだけ作り、行が足されても作り直さない。読み上げには出さず、動きを減らす設定の人には見せない", async () => {
  const grants: { current: EncounterGrantsResponse } = { current: { items: [], hasMore: false } };
  mockApi(serve(grants));
  const { container } = renderApp("/");
  await waitFor(() => expect(screen.queryByText("読み込み中…")).toBeNull());
  // カードが無いあいだは作らない（飾りなので、役割や名前では探せない）
  expect(container.querySelector("[aria-hidden='true'].motion-safe\\:block")).toBeNull();

  grants.current = { items: [grant("g1", ringo)], hasMore: false };
  returnToTab();
  await findCelebration();
  const confetti = container.querySelector("[aria-hidden='true'].motion-safe\\:block");
  if (!(confetti instanceof HTMLElement)) throw new Error("紙吹雪がありません");
  // 動きを減らす設定の人には出さない（ふだんは隠し、motion-safe のときだけ出す。1 枚ずつの動きも motion-safe）
  expect(confetti.className).toContain("hidden");
  expect(confetti.children.length).toBeGreaterThan(0);
  for (const piece of confetti.children) {
    expect(piece.className).toContain("motion-safe:animate-confetti");
  }

  // 行が足されても、同じ紙吹雪のまま（降り直さない）
  grants.current = { items: [grant("g1", ringo), grant("g2", mikan)], hasMore: false };
  returnToTab();
  await screen.findByText("りんご さん、みかん さんと会いました");
  expect(confetti.isConnected).toBe(true);
  expect(container.querySelector("[aria-hidden='true'].motion-safe\\:block")).toBe(confetti);
});

test("お祝いの問い合わせが 401 なら、カードもお祝いの欄のエラーも出さず、ほかの欄はそのまま出す（次の回を予約しないことは usePolling.test.ts で確かめる）", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetchMock = mockApi(
    serve({
      current: async () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
    }),
  );
  renderApp("/");
  await waitFor(() => expect(callsTo(fetchMock, "/api/me/encounter-grants")).toHaveLength(1));
  expect(await screen.findByText("今週はまだ、ポイントを獲得した人がいません。")).toBeTruthy();
  expect(await screen.findByText(/まだ、だれもポイントを獲得していません。/)).toBeTruthy();
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull();
  expect(screen.queryByRole("button", { name: "閉じる" })).toBeNull();
  // ログインの期限切れは、お祝いの欄では知らせない（みんなの獲得の欄の読み込みが知らせる）
  expect(screen.queryByText("ログインの期限が切れました")).toBeNull();
  expect(callsTo(fetchMock, "/api/me/encounter-grants")).toHaveLength(1);
});

test("ほかのユーザーのキーの storage イベントは無視し、カードも見た位置もそのまま", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  const fetchMock = mockApi(serve(grants));
  renderApp("/");
  await findCelebration();
  const calls = callsTo(fetchMock, "/api/me/encounter-grants").length;

  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: encounterSeenKey("someone-else"),
        newValue: "2026-12-19T09:30:00.000Z_g1",
      }),
    );
  });
  await new Promise((r) => setTimeout(r, 0));
  expect(screen.getByRole("heading", { name: "出会いのポイントが届きました" })).toBeTruthy();
  expect(callsTo(fetchMock, "/api/me/encounter-grants")).toHaveLength(calls);
  expect(window.localStorage.getItem(KEY)).toBeNull();
});

test("「閉じる」からフォーカスを外した（body に戻した）あとでカードが消えても、フォーカスは動かさない", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  mockApi(serve(grants));
  renderApp("/");
  await findCelebration();
  const close = screen.getByRole("button", { name: "閉じる" });
  act(() => close.focus());
  // 何も無い所をクリックしたなどで、フォーカスが body に戻った
  act(() => close.blur());
  expect(document.activeElement).toBe(document.body);

  grants.current = { items: [], hasMore: false };
  returnToTab();
  await waitFor(() =>
    expect(screen.queryByRole("heading", { name: "出会いのポイントが届きました" })).toBeNull(),
  );
  await new Promise((r) => setTimeout(r, 0));
  expect(document.activeElement).toBe(document.body);
});

test("新しい付与が届いたら、ベルの未読の件数も取り直す（最初の応答でも）。同じ行のままの読み直しでは取り直さない", async () => {
  const grants: { current: EncounterGrantsResponse } = {
    current: { items: [grant("g1", ringo)], hasMore: false },
  };
  const unread = { current: 1 };
  const fetchMock = mockApi({
    ...serve(grants),
    [UNREAD_COUNT_KEY]: () => Response.json({ count: unread.current }),
  });
  renderApp("/");
  await findCelebration();
  await screen.findByRole("link", { name: "お知らせ（未読 1 件）" });
  const unreadCalls = () => callsTo(fetchMock, "/api/notifications/unread-count").length;
  const grantCalls = () => callsTo(fetchMock, "/api/me/encounter-grants").length;
  // 最初の応答でも取り直す（開いたときの 1 回と、お祝いが届いたときの 1 回。
  // 開いたときの件数の読み込みのあとに付与が入っていても、件数が古いままにならないように）
  await waitFor(() => expect(unreadCalls()).toBe(2));

  // 同じ行のまま読み直したときは、タブへ戻ったときの 1 回だけ
  const before = grantCalls();
  returnToTab();
  await waitFor(() => expect(grantCalls()).toBe(before + 1));
  await act(async () => {});
  expect(unreadCalls()).toBe(3);

  // 新しい付与が届いたら、タブへ戻ったときの 1 回に加えて、もう 1 回取り直す
  grants.current = {
    items: [grant("g1", ringo), grant("g2", mikan, "2026-12-19T09:31:00.000Z")],
    hasMore: false,
  };
  unread.current = 2;
  returnToTab();
  await waitFor(() => expect(unreadCalls()).toBe(5));
  expect(await screen.findByRole("link", { name: "お知らせ（未読 2 件）" })).toBeTruthy();
});
