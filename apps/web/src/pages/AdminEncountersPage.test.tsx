import type { AdminEncounter, AdminEncountersResponse } from "@app/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, publicUser, renderApp } from "../../test/fake-api";

// 運営の出会いの画面（/admin/encounters）。一覧・付与・取り消しと、5 秒おきの読み直し。
// 読み直しは、タブを裏に回して戻す（戻ったらすぐ読む）ことで、タイマーを待たずに起こす。

const admin = { ...me, isAdmin: true };
/** 行の「取り消す」。読み上げでは、誰と誰の出会いかを括弧で添える（adminApproval.tsx の ActionButton） */
const CANCEL_BUTTON = /^取り消す（.+ さんと .+ さんの出会い）$/;
const ringo = publicUser("u-ringo", "りんご");
const mikan = publicUser("u-mikan", "みかん");
const momo = publicUser("u-momo", "もも");

function encounter(id: string, overrides: Partial<AdminEncounter> = {}): AdminEncounter {
  return {
    id,
    users: [momo, ringo],
    metAt: "2026-12-19T09:05:00.000Z",
    metOn: "2026-12-19",
    status: "pending",
    grantedAt: null,
    cancelledAt: null,
    rssi: null,
    durationSec: null,
    ...overrides,
  };
}

function page(
  items: AdminEncounter[],
  fields: Partial<AdminEncountersResponse> = {},
): AdminEncountersResponse {
  return {
    items,
    nextCursor: null,
    pendingCount: items.filter((item) => item.status === "pending").length,
    ...fields,
  };
}

type Serve = { current: AdminEncountersResponse | (() => Promise<Response>) };

/** 一覧を返す API。list.current は呼ばれた時点の値を返す。cursor 付き（もっと見る）は older で返す */
function serve(list: Serve, older?: () => Response | Promise<Response>) {
  return {
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/admin/encounters": (url: URL) => {
      if (url.searchParams.has("cursor")) {
        if (!older) throw new Error("続きは用意していません");
        return older();
      }
      const current = list.current;
      return typeof current === "function" ? current() : Response.json(current);
    },
  };
}

/** タブを裏に回してから戻す。戻ったら一覧をすぐ読み直す */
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

async function findRows() {
  const list = await screen.findByRole("list", { name: "出会いの一覧" });
  return within(list).getAllByRole("listitem");
}

test("2 人の名前（ページへのリンク）・状態・会った日時を新しい順に出す。取り消し済みには取り消すボタンを出さない", async () => {
  mockApi(
    serve({
      current: page([
        encounter("e4", { metAt: "2026-12-19T09:05:00.000Z", rssi: -48, durationSec: 3 }),
        encounter("e3", {
          users: [momo, mikan],
          metAt: "2026-12-19T08:40:00.000Z",
          status: "granted",
          grantedAt: "2026-12-19T08:50:00.000Z",
        }),
        encounter("e2", {
          users: [ringo, mikan],
          metAt: "2026-12-19T08:10:00.000Z",
          status: "cancelled",
          cancelledAt: "2026-12-19T08:20:00.000Z",
        }),
        encounter("e1", {
          metAt: "2026-12-18T08:10:00.000Z",
          status: "cancelled",
          grantedAt: "2026-12-18T09:00:00.000Z",
          cancelledAt: "2026-12-18T10:00:00.000Z",
        }),
      ]),
    }),
  );
  renderApp("/admin/encounters");

  expect(await screen.findByRole("heading", { level: 1, name: "出会い" })).toBeTruthy();
  const rows = await findRows();
  expect(rows).toHaveLength(4);

  expect(within(rows[0]!).getByRole("link", { name: "もも" }).getAttribute("href")).toBe(
    "/users/u-momo",
  );
  expect(within(rows[0]!).getByRole("link", { name: "りんご" })).toBeTruthy();
  expect(within(rows[0]!).getByText("未付与")).toBeTruthy();
  expect(within(rows[0]!).getByText("2026年12月19日 18:05")).toBeTruthy();
  expect(within(rows[0]!).getByText("電波の強さ -48 dBm")).toBeTruthy();
  expect(within(rows[0]!).getByText("近くにいた時間 3 秒")).toBeTruthy();
  expect(within(rows[0]!).getByRole("button", { name: CANCEL_BUTTON })).toBeTruthy();

  expect(within(rows[1]!).getByText("付与済み")).toBeTruthy();
  expect(within(rows[1]!).getByRole("button", { name: CANCEL_BUTTON })).toBeTruthy();

  expect(within(rows[2]!).getByText("取り消し済み")).toBeTruthy();
  expect(within(rows[2]!).queryByRole("button")).toBeNull();
  expect(within(rows[3]!).getByText("取り消し済み（ポイントも戻した）")).toBeTruthy();

  expect(screen.getByText("まだポイントを付けていない出会いが 1 件あります")).toBeTruthy();
  expect(screen.getByText("1 件につき、2 人に 10 ポイントずつ付きます。")).toBeTruthy();
});

test("出会いが 1 件も無ければ、そう書く", async () => {
  mockApi(serve({ current: page([]) }));
  renderApp("/admin/encounters");
  expect(
    await screen.findByText(
      "まだ出会いの記録がありません。デバイスを持ったメンバーどうしが会うと、ここに並びます。",
    ),
  ).toBeTruthy();
});

test("未付与が 0 件なら、ポイントを付けるボタンは押せない状態にして理由を添える（フォーカスは届く）", async () => {
  const fetchMock = mockApi(
    serve({ current: page([encounter("e1", { status: "granted", grantedAt: "x" })]) }),
  );
  renderApp("/admin/encounters");

  const button = await screen.findByRole("button", { name: "ポイントを付ける" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  const describedBy = button.getAttribute("aria-describedby") ?? "";
  expect(document.getElementById(describedBy)?.textContent).toBe("付与する出会いはありません。");

  button.focus();
  expect(document.activeElement).toBe(button);
  await userEvent.click(button);
  expect(screen.queryByRole("group")).toBeNull();
  expect(callsTo(fetchMock, "/api/admin/encounters/grant")).toHaveLength(0);
});

test("ポイントを付けるときは確認を挟み、確定したら付けた件数と人数を出して読み直す", async () => {
  const list: Serve = {
    current: page([encounter("e2", { users: [momo, mikan] }), encounter("e1")]),
  };
  const pending = deferred<Response>();
  const fetchMock = mockApi({
    ...serve(list),
    "POST /api/admin/encounters/grant": () => pending.promise,
  });
  renderApp("/admin/encounters");

  const opener = await screen.findByRole("button", { name: "ポイントを付ける" });
  expect(opener.getAttribute("aria-disabled")).toBe("false");
  await userEvent.click(opener);
  const confirm = screen.getByRole("group", {
    name: "まだポイントを付けていない出会い 2 件に、ポイントを付けますか？",
  });
  expect(within(confirm).getByText("1 件につき、2 人に 10 ポイントずつ付きます。")).toBeTruthy();
  // 問いかけにフォーカスが移る（確定のボタンではない）
  expect(document.activeElement?.textContent).toBe(
    "まだポイントを付けていない出会い 2 件に、ポイントを付けますか？",
  );
  expect(callsTo(fetchMock, "/api/admin/encounters/grant")).toHaveLength(0);

  await userEvent.click(within(confirm).getByRole("button", { name: "付与を確定する" }));
  expect(within(confirm).getByRole("button", { name: "送信中…" })).toBeTruthy();

  const before = callsTo(fetchMock, "/api/admin/encounters").length;
  list.current = page([
    encounter("e2", { users: [momo, mikan], status: "granted", grantedAt: "x" }),
    encounter("e1", { status: "granted", grantedAt: "x" }),
  ]);
  pending.resolve(Response.json({ ok: true, grantedCount: 2 }));

  const notice = await screen.findByText("2 件の出会いに、4 人分のポイントを付けました。");
  expect(screen.getByText("ポイントを付けました")).toBeTruthy();
  // 結果の囲みへフォーカスを移す
  await waitFor(() => expect(document.activeElement).toBe(notice.closest("[tabindex='-1']")));
  // 確認は閉じている（結果の囲みも role="group" なので、確認の名前で探す）
  expect(
    screen.queryByRole("group", {
      name: "まだポイントを付けていない出会い 2 件に、ポイントを付けますか？",
    }),
  ).toBeNull();
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/admin/encounters").length).toBeGreaterThan(before),
  );
  expect(await screen.findByText("付与する出会いはありません。")).toBeTruthy();
});

test("別の運営が先に付けていて 0 件だったら、付与する出会いはなかったと出す", async () => {
  mockApi({
    ...serve({ current: page([encounter("e1")]) }),
    "POST /api/admin/encounters/grant": () => Response.json({ ok: true, grantedCount: 0 }),
  });
  renderApp("/admin/encounters");

  await userEvent.click(await screen.findByRole("button", { name: "ポイントを付ける" }));
  await userEvent.click(screen.getByRole("button", { name: "付与を確定する" }));
  expect(await screen.findByText("付与する出会いはありませんでした")).toBeTruthy();
});

test("付与済みの出会いの取り消しは、戻す点数を確認に書き、確定したらその行を取り消し済みにする", async () => {
  const granted = encounter("e1", { status: "granted", grantedAt: "2026-12-19T09:10:00.000Z" });
  const list: Serve = { current: page([granted]) };
  const fetchMock = mockApi({
    ...serve(list),
    "POST /api/admin/encounters/e1/cancel": () => {
      const cancelled = {
        ...granted,
        status: "cancelled",
        cancelledAt: "2026-12-19T09:20:00.000Z",
      };
      list.current = page([cancelled as AdminEncounter]);
      return Response.json({ ok: true, encounter: cancelled });
    },
  });
  renderApp("/admin/encounters");

  const [row] = await findRows();
  const opener = within(row!).getByRole("button", { name: CANCEL_BUTTON });
  await userEvent.click(opener);
  const confirm = within(row!).getByRole("group", {
    name: "もも さんと りんご さんの出会いを取り消しますか？",
  });
  expect(
    within(confirm).getByText(
      "ポイントを付けてあるので、2 人から 10 ポイントずつ戻します。取り消しは元に戻せません。",
    ),
  ).toBeTruthy();

  // やめたら送らず、押したボタンへ戻す
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(opener);
  expect(callsTo(fetchMock, "/api/admin/encounters/e1/cancel")).toHaveLength(0);

  await userEvent.click(opener);
  await userEvent.click(screen.getByRole("button", { name: "取り消しを確定する" }));
  expect(await screen.findByText("出会いを取り消しました")).toBeTruthy();
  expect(
    screen.getByText(
      "もも さんと りんご さんの出会いを取り消しました。2 人から 10 ポイントずつ戻しました。",
    ),
  ).toBeTruthy();
  expect(within((await findRows())[0]!).getByText("取り消し済み（ポイントも戻した）")).toBeTruthy();
});

test("未付与の出会いの取り消しは、ポイントが動かないと確認に書く。もう取り消されていたら理由を出す", async () => {
  mockApi({
    ...serve({ current: page([encounter("e1")]) }),
    "POST /api/admin/encounters/e1/cancel": () =>
      Response.json({ ok: false, error: "already_cancelled" }, { status: 409 }),
  });
  renderApp("/admin/encounters");

  await userEvent.click(await screen.findByRole("button", { name: CANCEL_BUTTON }));
  expect(
    screen.getByText(
      "まだポイントを付けていないので、ポイントは動きません。取り消しは元に戻せません。",
    ),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "取り消しを確定する" }));
  expect(await screen.findByText("出会いを取り消せませんでした")).toBeTruthy();
  expect(
    screen.getByText("この出会いはすでに取り消されています。最新の一覧を読み込み直しました。"),
  ).toBeTruthy();
});

test("読み直しで届いた行は、同じ ID を置き換えて新しい行を先頭に足し、「もっと見る」で足した古い行は残す", async () => {
  const list: Serve = {
    current: page(
      [
        encounter("e3", { metAt: "2026-12-19T09:00:00.000Z" }),
        encounter("e2", { metAt: "2026-12-19T08:00:00.000Z" }),
      ],
      { nextCursor: "2026-12-19T08:00:00.000Z_e2" },
    ),
  };
  const fetchMock = mockApi(
    serve(list, () =>
      Response.json(
        page([encounter("e1", { metAt: "2026-12-18T08:00:00.000Z" })], { pendingCount: null }),
      ),
    ),
  );
  renderApp("/admin/encounters");
  await findRows();

  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(3));
  expect(callsTo(fetchMock, "/api/admin/encounters").at(-1)!.searchParams.get("cursor")).toBe(
    "2026-12-19T08:00:00.000Z_e2",
  );

  // 新しい出会いが届き、e3 は付与済みになり、e2 は新しい 2 件から押し出された
  list.current = page([
    encounter("e4", { users: [momo, mikan], metAt: "2026-12-19T10:00:00.000Z" }),
    encounter("e3", { metAt: "2026-12-19T09:00:00.000Z", status: "granted", grantedAt: "x" }),
  ]);
  returnToTab();
  await waitFor(async () => expect(await findRows()).toHaveLength(4));
  const rows = await findRows();
  expect(within(rows[0]!).getByRole("link", { name: "みかん" })).toBeTruthy();
  expect(within(rows[1]!).getByText("付与済み")).toBeTruthy();
  expect(within(rows[2]!).getByText("未付与")).toBeTruthy();
  expect(within(rows[3]!).getByText("2026年12月18日 17:00")).toBeTruthy();
  // 読み直しで「もっと見る」の続きの位置は変えないので、読み切ったあとは「すべて表示しました。」のまま
  expect(screen.getByText("すべて表示しました。")).toBeTruthy();
});

test("付与したら、一覧を新しい最初のページに置き直す。「もっと見る」で足した古い行は捨て、もう一度「もっと見る」で読める", async () => {
  const list: Serve = {
    current: page([encounter("e2", { metAt: "2026-12-19T09:00:00.000Z" })], {
      nextCursor: "c",
      pendingCount: 2,
    }),
  };
  const older: { current: AdminEncounter } = {
    current: encounter("e1", { metAt: "2026-12-18T09:00:00.000Z" }),
  };
  const fetchMock = mockApi({
    ...serve(list, () => Response.json(page([older.current], { pendingCount: null }))),
    "POST /api/admin/encounters/grant": () => {
      list.current = page(
        [encounter("e2", { metAt: "2026-12-19T09:00:00.000Z", status: "granted", grantedAt: "x" })],
        { nextCursor: "c" },
      );
      older.current = encounter("e1", {
        metAt: "2026-12-18T09:00:00.000Z",
        status: "granted",
        grantedAt: "x",
      });
      return Response.json({ ok: true, grantedCount: 2 });
    },
  });
  renderApp("/admin/encounters");
  await findRows();
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(2));

  await userEvent.click(screen.getByRole("button", { name: "ポイントを付ける" }));
  await userEvent.click(screen.getByRole("button", { name: "付与を確定する" }));
  await screen.findByText("ポイントを付けました");
  // 古い行は捨て、新しい最初のページ（サーバーの値）だけを出す
  await waitFor(async () => expect(await findRows()).toHaveLength(1));
  expect(within((await findRows())[0]!).getByText("付与済み")).toBeTruthy();

  // 続きは置き直したページの nextCursor から読み直せる
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(2));
  expect(within((await findRows())[1]!).getByText("付与済み")).toBeTruthy();
  expect(
    callsTo(fetchMock, "/api/admin/encounters")
      .filter((url) => url.searchParams.has("cursor"))
      .map((url) => url.searchParams.get("cursor")),
  ).toEqual(["c", "c"]);
});

test("付与しても、画面の行の状態は推測で書き換えない（付けた件数が 0 でも、ほかの運営が取り消した古い行でも）", async () => {
  const list: Serve = {
    current: page([encounter("e2", { metAt: "2026-12-19T09:00:00.000Z" })], {
      nextCursor: "c",
      pendingCount: 2,
    }),
  };
  const older: { current: AdminEncounter } = {
    current: encounter("e1", { metAt: "2026-12-18T09:00:00.000Z" }),
  };
  mockApi({
    ...serve(list, () => Response.json(page([older.current], { pendingCount: null }))),
    // ほかの運営が先に、2 件とも取り消していた
    "POST /api/admin/encounters/grant": () => {
      list.current = page(
        [
          encounter("e2", {
            metAt: "2026-12-19T09:00:00.000Z",
            status: "cancelled",
            cancelledAt: "y",
          }),
        ],
        { nextCursor: "c" },
      );
      older.current = encounter("e1", {
        metAt: "2026-12-18T09:00:00.000Z",
        status: "cancelled",
        cancelledAt: "y",
      });
      return Response.json({ ok: true, grantedCount: 0 });
    },
  });
  renderApp("/admin/encounters");
  await findRows();
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(2));

  await userEvent.click(screen.getByRole("button", { name: "ポイントを付ける" }));
  await userEvent.click(screen.getByRole("button", { name: "付与を確定する" }));
  expect(await screen.findByText("付与する出会いはありませんでした")).toBeTruthy();
  await waitFor(async () => expect(await findRows()).toHaveLength(1));
  expect(within((await findRows())[0]!).getByText("取り消し済み")).toBeTruthy();
  expect(screen.queryByText("付与済み")).toBeNull();

  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(2));
  expect(within((await findRows())[1]!).getByText("取り消し済み")).toBeTruthy();
  expect(screen.queryByText("付与済み")).toBeNull();
});

test("「もっと見る」の応答待ちに付与を確定したら、遅れて届いた「もっと見る」の古い応答は捨てる", async () => {
  const list: Serve = {
    current: page([encounter("e2", { metAt: "2026-12-19T09:00:00.000Z" })], { nextCursor: "c" }),
  };
  const more = deferred<Response>();
  mockApi({
    ...serve(list, () => more.promise),
    "POST /api/admin/encounters/grant": () => {
      // 置き直したページの続きの位置は、前と同じ値になる（続きの位置の比較だけでは、古い応答を見分けられない）
      list.current = page(
        [encounter("e2", { metAt: "2026-12-19T09:00:00.000Z", status: "granted", grantedAt: "x" })],
        { nextCursor: "c" },
      );
      return Response.json({ ok: true, grantedCount: 2 });
    },
  });
  renderApp("/admin/encounters");
  await findRows();

  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await userEvent.click(screen.getByRole("button", { name: "ポイントを付ける" }));
  await userEvent.click(screen.getByRole("button", { name: "付与を確定する" }));
  await screen.findByText("ポイントを付けました");
  await waitFor(async () =>
    expect(within((await findRows())[0]!).getByText("付与済み")).toBeTruthy(),
  );

  // 付与の前の状態（未付与）の古い行が遅れて届く
  more.resolve(
    Response.json(
      page([encounter("e1", { metAt: "2026-12-18T09:00:00.000Z" })], { pendingCount: null }),
    ),
  );
  await new Promise((r) => setTimeout(r, 0));
  expect(await findRows()).toHaveLength(1);
  expect(screen.queryByText("未付与")).toBeNull();
});

test("古い行の取り消しが 409（もう取り消されていた）になったら、一覧を置き直し、もう一度「もっと見る」で最新の状態を読める", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const list: Serve = {
    current: page([encounter("e2", { metAt: "2026-12-19T09:00:00.000Z" })], { nextCursor: "c" }),
  };
  const older: { current: AdminEncounter } = {
    current: encounter("e1", { users: [momo, mikan], metAt: "2026-12-18T09:00:00.000Z" }),
  };
  mockApi({
    ...serve(list, () => Response.json(page([older.current], { pendingCount: null }))),
    "POST /api/admin/encounters/e1/cancel": () => {
      older.current = { ...older.current, status: "cancelled", cancelledAt: "y" };
      return Response.json({ ok: false, error: "already_cancelled" }, { status: 409 });
    },
  });
  renderApp("/admin/encounters");
  await findRows();
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(2));

  const old = (await findRows())[1]!;
  await userEvent.click(within(old).getByRole("button", { name: CANCEL_BUTTON }));
  await userEvent.click(screen.getByRole("button", { name: "取り消しを確定する" }));
  const message = await screen.findByText(
    "この出会いはすでに取り消されています。最新の一覧を読み込み直しました。",
  );
  // 押したボタンの行は消えるので、フォーカスは結果の表示へ移す（body に落とさない）
  await waitFor(() => expect(document.activeElement).toBe(message.closest("[tabindex='-1']")));
  await waitFor(async () => expect(await findRows()).toHaveLength(1));
  expect(document.activeElement).toBe(message.closest("[tabindex='-1']"));

  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(async () => expect(await findRows()).toHaveLength(2));
  expect(within((await findRows())[1]!).getByText("取り消し済み")).toBeTruthy();
});

test("取り消しの結果の文は、確認を開いた時点ではなく、応答の出会いが付与済みだったかで決める", async () => {
  // 画面では未付与だったが、確定までのあいだに付与されていた
  const shown = encounter("e1");
  const list: Serve = { current: page([shown]) };
  mockApi({
    ...serve(list),
    "POST /api/admin/encounters/e1/cancel": () => {
      const cancelled: AdminEncounter = {
        ...shown,
        status: "cancelled",
        grantedAt: "2026-12-19T09:10:00.000Z",
        cancelledAt: "2026-12-19T09:20:00.000Z",
      };
      list.current = page([cancelled]);
      return Response.json({ ok: true, encounter: cancelled });
    },
  });
  renderApp("/admin/encounters");
  await findRows();

  await userEvent.click(screen.getByRole("button", { name: CANCEL_BUTTON }));
  expect(
    screen.getByText(
      "まだポイントを付けていないので、ポイントは動きません。取り消しは元に戻せません。",
    ),
  ).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: "取り消しを確定する" }));
  expect(
    await screen.findByText(
      "もも さんと りんご さんの出会いを取り消しました。2 人から 10 ポイントずつ戻しました。",
    ),
  ).toBeTruthy();
  expect(within((await findRows())[0]!).getByText("取り消し済み（ポイントも戻した）")).toBeTruthy();
});

test("確認の文は、開いているあいだに読み直しで状態が変わったら、いまの状態に合わせて変わる", async () => {
  const list: Serve = {
    current: page([encounter("e2", { users: [momo, mikan] }), encounter("e1")]),
  };
  mockApi(serve(list));
  renderApp("/admin/encounters");
  const [, row] = await findRows();

  // 取り消しの確認: 未付与 → 付与済みになったら、戻す点数を書く
  const opener = within(row!).getByRole("button", { name: CANCEL_BUTTON });
  await userEvent.click(opener);
  expect(
    within(row!).getByText(
      "まだポイントを付けていないので、ポイントは動きません。取り消しは元に戻せません。",
    ),
  ).toBeTruthy();
  list.current = page([
    encounter("e2", { users: [momo, mikan] }),
    encounter("e1", { status: "granted", grantedAt: "x" }),
  ]);
  returnToTab();
  expect(
    await within(row!).findByText(
      "ポイントを付けてあるので、2 人から 10 ポイントずつ戻します。取り消しは元に戻せません。",
    ),
  ).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(opener);

  // 付与の確認: 開いたあとに未付与の件数が増えたら、問いかけの件数も変わる
  await userEvent.click(screen.getByRole("button", { name: "ポイントを付ける" }));
  expect(
    screen.getByRole("group", {
      name: "まだポイントを付けていない出会い 1 件に、ポイントを付けますか？",
    }),
  ).toBeTruthy();
  list.current = page([
    encounter("e3", { users: [ringo, mikan], metAt: "2026-12-19T10:00:00.000Z" }),
    encounter("e2", { users: [momo, mikan] }),
    encounter("e1", { status: "granted", grantedAt: "x" }),
  ]);
  returnToTab();
  expect(
    await screen.findByRole("group", {
      name: "まだポイントを付けていない出会い 2 件に、ポイントを付けますか？",
    }),
  ).toBeTruthy();
});

test("読み直しで届いたページに続きがあり、出している行と 1 件も重ならなければ、一覧をそのページに置き換える（あいだに穴を作らない）", async () => {
  const list: Serve = {
    current: page(
      [
        encounter("e2", { metAt: "2026-12-19T08:00:00.000Z" }),
        encounter("e1", { metAt: "2026-12-19T07:00:00.000Z" }),
      ],
      { nextCursor: "c1" },
    ),
  };
  const fetchMock = mockApi(serve(list, () => Response.json(page([], { pendingCount: null }))));
  renderApp("/admin/encounters");
  await findRows();

  // タブが裏のあいだに 51 件以上届き、新しい 50 件は e2・e1 と重ならない（ここでは 2 件で表す）
  list.current = page(
    [
      encounter("e9", { metAt: "2026-12-19T10:00:00.000Z" }),
      encounter("e8", { metAt: "2026-12-19T09:30:00.000Z" }),
    ],
    { nextCursor: "c9" },
  );
  returnToTab();
  await waitFor(async () => {
    const rows = await findRows();
    expect(rows).toHaveLength(2);
    expect(within(rows[1]!).getByText("2026年12月19日 18:30")).toBeTruthy();
  });

  // 続きは、置き換えたページの nextCursor から読む（あいだの行も、そこから読める）
  await userEvent.click(screen.getByRole("button", { name: "もっと見る" }));
  await waitFor(() =>
    expect(callsTo(fetchMock, "/api/admin/encounters").at(-1)!.searchParams.get("cursor")).toBe(
      "c9",
    ),
  );
});

test("穴を作らないための置き換えでも、取り消しの確認を開いている行は残す", async () => {
  const list: Serve = {
    current: page([encounter("e1", { metAt: "2026-12-19T07:00:00.000Z" })], { nextCursor: "c1" }),
  };
  mockApi(serve(list));
  renderApp("/admin/encounters");
  const [row] = await findRows();
  const opener = within(row!).getByRole("button", { name: CANCEL_BUTTON });
  await userEvent.click(opener);

  list.current = page([encounter("e9", { metAt: "2026-12-19T10:00:00.000Z" })], {
    nextCursor: "c9",
  });
  returnToTab();
  await waitFor(async () => expect(await findRows()).toHaveLength(2));
  // 確認と、やめたときのフォーカスの戻り先は消えない
  expect(
    screen.getByRole("group", { name: "もも さんと りんご さんの出会いを取り消しますか？" }),
  ).toBeTruthy();
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(opener);
});

test("操作の前に始めた読み直しの応答が、操作のあとに届いても、古い状態に巻き戻さない", async () => {
  const stale = deferred<Response>();
  const list: Serve = { current: page([encounter("e1")]) };
  mockApi({
    ...serve(list),
    "POST /api/admin/encounters/grant": () => {
      list.current = page([encounter("e1", { status: "granted", grantedAt: "x" })]);
      return Response.json({ ok: true, grantedCount: 1 });
    },
  });
  renderApp("/admin/encounters");
  await findRows();

  // 5 秒おきの読み直しが応答を待っているあいだに、付与する
  list.current = () => stale.promise;
  returnToTab();
  await userEvent.click(screen.getByRole("button", { name: "ポイントを付ける" }));
  await userEvent.click(screen.getByRole("button", { name: "付与を確定する" }));
  await screen.findByText("ポイントを付けました");
  await waitFor(async () =>
    expect(within((await findRows())[0]!).getByText("付与済み")).toBeTruthy(),
  );

  // 操作の前の状態（未付与）が遅れて届く
  stale.resolve(Response.json(page([encounter("e1")])));
  await new Promise((r) => setTimeout(r, 0));
  expect(within((await findRows())[0]!).getByText("付与済み")).toBeTruthy();
  expect(screen.getByText("付与する出会いはありません。")).toBeTruthy();
});

test("読み直しのあいだも、読み込み中の表示には戻さない", async () => {
  const slow = deferred<Response>();
  const list: Serve = { current: page([encounter("e1")]) };
  mockApi(serve(list));
  renderApp("/admin/encounters");
  await findRows();

  list.current = () => slow.promise;
  returnToTab();
  expect(screen.queryByText("読み込み中…")).toBeNull();
  expect(await findRows()).toHaveLength(1);
  slow.resolve(Response.json(page([encounter("e1")])));
});

test("読み直しが 401 になったら、一覧は残したまま、ログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const list: Serve = { current: page([encounter("e1")]) };
  mockApi(serve(list));
  renderApp("/admin/encounters");
  await findRows();
  expect(screen.queryByRole("button", { name: "ログインし直す" })).toBeNull();

  list.current = async () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  returnToTab();
  expect(await screen.findByRole("button", { name: "ログインし直す" })).toBeTruthy();
  expect(await findRows()).toHaveLength(1);
});

test("一覧を読み込めなければ、やり直しのボタンを出す。401 ならログインし直す案内にする", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/admin/encounters": () =>
      Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/admin/encounters");
  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
});

test("最初の読み込みに失敗したあと「もう一度読み込む」を押すと、応答が来るまで読み込み中と出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const retry = deferred<Response>();
  const list: Serve = { current: async () => new Response(null, { status: 500 }) };
  mockApi(serve(list));
  renderApp("/admin/encounters");

  const button = await screen.findByRole("button", { name: "もう一度読み込む" });
  expect(screen.getByText("出会いを読み込めませんでした")).toBeTruthy();
  list.current = () => retry.promise;
  await userEvent.click(button);
  expect(await screen.findByText("読み込み中…")).toBeTruthy();
  expect(screen.queryByText("出会いを読み込めませんでした")).toBeNull();

  retry.resolve(Response.json(page([encounter("e1")])));
  expect(await findRows()).toHaveLength(1);
});
