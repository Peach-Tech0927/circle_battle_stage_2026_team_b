import type { MyHistoryItem, MySummaryResponse } from "@app/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { spokenText, visibleText } from "../../test/text";

function entry(id: string, fields: Partial<MyHistoryItem> = {}): MyHistoryItem {
  return {
    id,
    taskId: null,
    taskTitle: `タスク${id}`,
    points: 10,
    createdAt: "2026-12-19T09:30:00.000Z",
    reason: "task",
    reversed: false,
    reversesEntryId: null,
    reversedReason: null,
    ...fields,
  };
}

function summary(fields: Partial<MySummaryResponse> = {}): MySummaryResponse {
  return {
    user: me,
    totalPoints: 0,
    weekPoints: 0,
    totalRank: null,
    weekRank: null,
    activeTasks: [],
    adminReleasedTasks: [],
    history: { items: [], nextCursor: null },
    ...fields,
  };
}

/** 「累計」「今週」の枠の中身 */
const standing = (label: string) => screen.getByText(label, { selector: "dt" }).nextElementSibling;

test("取り消しの行と、あとで取り消された獲得を、言葉で見分けられるように出す", async () => {
  mockApi({
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          totalPoints: 10,
          weekPoints: -10,
          totalRank: 4,
          history: {
            items: [
              entry("r1", {
                taskTitle: "部室の掃除",
                points: -20,
                reason: "reversal",
                reversesEntryId: "g1",
                reversedReason: "task",
              }),
              entry("g2", { taskTitle: "README を書く", points: 10 }),
              entry("g1", { taskTitle: "部室の掃除", points: 20, reversed: true }),
            ],
            nextCursor: null,
          },
        }),
      ),
  });
  renderApp("/me");

  const rows = within(await screen.findByRole("list", { name: "獲得履歴" })).getAllByRole(
    "listitem",
  );
  expect(rows).toHaveLength(3);
  // 取り消しの行: 「取り消し」のラベルとマイナスの点数
  expect(within(rows[0]!).getByText("取り消し")).toBeTruthy();
  expect(visibleText(rows[0])).toContain("-20pt");
  expect(spokenText(rows[0])).toContain("マイナス20ポイント");
  // ふつうの獲得には、取り消しのラベルが付かない
  expect(within(rows[1]!).queryByText(/取り消し/)).toBeNull();
  expect(visibleText(rows[1])).toContain("+10pt");
  expect(spokenText(rows[1])).toContain("プラス10ポイント");
  // あとで取り消された獲得: 「取り消し済み」のラベルと説明
  expect(within(rows[2]!).getByText("取り消し済み")).toBeTruthy();
  expect(within(rows[2]!).getByText("この獲得は、あとで承認が取り消されました。")).toBeTruthy();

  // 見える文字は「10pt」、読み上げでは「10ポイント」。順位は隠さない
  expect(visibleText(standing("累計"))).toBe("10pt順位: 4位");
  expect(spokenText(standing("累計"))).toBe("10ポイント順位: 4位");
  // 今週の合計はマイナスになりうる。順位がなければ「なし」
  expect(visibleText(standing("今週"))).toBe("-10pt順位: なし");
  expect(spokenText(standing("今週"))).toBe("マイナス10ポイント順位: なし");
});

test("取り組み中のタスクは、タイトル（タスク詳細へのリンク）・種類・配点・状態を出す", async () => {
  mockApi({
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          activeTasks: [
            {
              progressId: "p1",
              status: "in_progress",
              joinedAt: "2026-12-18T00:00:00.000Z",
              task: {
                id: "t1",
                title: "README を書く",
                type: "growth",
                rewardPoints: 10,
                status: "open",
              },
            },
            {
              progressId: "p2",
              status: "submitted",
              joinedAt: "2026-12-18T00:00:00.000Z",
              task: {
                id: "t2",
                title: "紹介文を書く",
                type: "contribution",
                rewardPoints: 30,
                status: "closed",
              },
            },
          ],
        }),
      ),
  });
  renderApp("/me");

  const rows = within(await screen.findByRole("list", { name: "取り組み中のタスク" })).getAllByRole(
    "listitem",
  );
  // タイトルはタスク詳細へのリンクにする
  expect(within(rows[0]!).getByRole("link", { name: "README を書く" }).getAttribute("href")).toBe(
    "/tasks/t1",
  );
  expect(within(rows[1]!).getByRole("link", { name: "紹介文を書く" }).getAttribute("href")).toBe(
    "/tasks/t2",
  );
  expect(rows[0]!.textContent).toContain("参加中");
  expect(rows[0]!.textContent).toContain("成長タスク・10pt");
  expect(rows[1]!.textContent).toContain("承認待ち");
  expect(rows[1]!.textContent).toContain("貢献タスク・30pt");
  expect(screen.getByText("まだ、ポイントを獲得していません。")).toBeTruthy();
});

test("順位がなければ「なし」を出し、取り組み中のタスクがなければその旨を出す", async () => {
  mockApi({ "GET /api/me/summary": () => Response.json(summary()) });
  renderApp("/me");

  expect(await screen.findByText("取り組み中のタスクはありません。")).toBeTruthy();
  expect(visibleText(standing("累計"))).toBe("0pt順位: なし");
  expect(visibleText(standing("今週"))).toBe("0pt順位: なし");
  expect(spokenText(standing("今週"))).toBe("0ポイント順位: なし");
});

test("履歴の「もっと見る」は /api/me/history に nextCursor を渡す", async () => {
  const fetchMock = mockApi({
    "GET /api/me/summary": () =>
      Response.json(summary({ history: { items: [entry("1")], nextCursor: "cursor-1" } })),
    "GET /api/me/history": () => Response.json({ items: [entry("2")], nextCursor: null }),
  });
  renderApp("/me");

  await userEvent.click(await screen.findByRole("button", { name: "もっと見る" }));
  expect(await screen.findByText("『タスク2』")).toBeTruthy();
  expect(
    callsTo(fetchMock, "/api/me/history").map((url) => url.searchParams.get("cursor")),
  ).toEqual(["cursor-1"]);
  expect(screen.queryByRole("button", { name: "もっと見る" })).toBeNull();
});

test("出会いの獲得は『』で囲まずに出し、取り消されたものは出会いの言い方で説明する", async () => {
  mockApi({
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          history: {
            items: [
              entry("r1", {
                taskTitle: "りんご さんと会った",
                points: -10,
                reason: "reversal",
                reversesEntryId: "g1",
                reversedReason: "encounter",
              }),
              entry("g2", { taskTitle: "みかん さんと会った", reason: "encounter" }),
              entry("g1", {
                taskTitle: "りんご さんと会った",
                reason: "encounter",
                reversed: true,
              }),
            ],
            nextCursor: null,
          },
        }),
      ),
  });
  renderApp("/me");

  const rows = within(await screen.findByRole("list", { name: "獲得履歴" })).getAllByRole(
    "listitem",
  );
  // 取り消しの行: 取り消した付与が出会いなので、出会いの言い方で説明する
  expect(within(rows[0]!).getByText("取り消し")).toBeTruthy();
  expect(within(rows[0]!).getByText("りんご さんと会った")).toBeTruthy();
  expect(
    within(rows[0]!).getByText("出会いの記録が取り消されたため、ポイントを差し引きました。"),
  ).toBeTruthy();
  // ふつうの出会いの獲得
  expect(within(rows[1]!).getByText("みかん さんと会った")).toBeTruthy();
  expect(within(rows[1]!).queryByText(/取り消し/)).toBeNull();
  // あとで取り消された出会いの獲得
  expect(within(rows[2]!).getByText("取り消し済み")).toBeTruthy();
  expect(
    within(rows[2]!).getByText("この獲得は、あとで出会いの記録が取り消されました。"),
  ).toBeTruthy();
  expect(rows[2]!.textContent).not.toContain("『");
});

test("取り消した付与が次のページにあっても、取り消しの行は API の reversedReason で出会いの言い方にする", async () => {
  mockApi({
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          history: {
            items: [
              entry("r1", {
                taskTitle: "りんご さんと会った",
                points: -10,
                reason: "reversal",
                reversesEntryId: "g1",
                reversedReason: "encounter",
              }),
            ],
            nextCursor: "cursor-1",
          },
        }),
      ),
    "GET /api/me/history": () =>
      Response.json({
        items: [
          entry("g1", { taskTitle: "りんご さんと会った", reason: "encounter", reversed: true }),
        ],
        nextCursor: null,
      }),
  });
  renderApp("/me");

  const [row] = within(await screen.findByRole("list", { name: "獲得履歴" })).getAllByRole(
    "listitem",
  );
  // 元の付与（g1）はまだ読み込んでいないが、タスクの言い方（『』・承認の取り消し）にはしない
  expect(within(row!).getByText("りんご さんと会った")).toBeTruthy();
  expect(
    within(row!).getByText("出会いの記録が取り消されたため、ポイントを差し引きました。"),
  ).toBeTruthy();
  expect(row!.textContent).not.toContain("『");
  expect(row!.textContent).not.toContain("承認が取り消された");
});

describe("すべての端末からログアウト", () => {
  const question = "すべての端末からログアウトしますか？";
  const openerName = "すべての端末からログアウト";
  const confirmName = "すべての端末からログアウトする";

  test("確認を挟み、「やめる」や Esc なら送らない。開いたら問いかけに、やめたら開いたボタンにフォーカスを移す", async () => {
    const fetchMock = mockApi({ "GET /api/me/summary": () => Response.json(summary()) });
    renderApp("/me");

    const opener = await screen.findByRole("button", { name: openerName });
    await userEvent.click(opener);
    const group = screen.getByRole("group", { name: question });
    expect(within(group).getByText("この端末もログアウトします。")).toBeTruthy();
    expect(document.activeElement).toBe(within(group).getByText(question));
    expect(opener.getAttribute("aria-disabled")).toBe("true");

    await userEvent.click(within(group).getByRole("button", { name: "やめる" }));
    expect(screen.queryByText(question)).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(opener.getAttribute("aria-disabled")).toBe("false");

    await userEvent.click(opener);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText(question)).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(callsTo(fetchMock, "/api/auth/logout-all")).toHaveLength(0);
  });

  test("確定すると POST /api/auth/logout-all を 1 回だけ送り、成功したら next を付けずにログイン画面へ移る", async () => {
    const response = deferred<Response>();
    const fetchMock = mockApi({
      "GET /api/me/summary": () => Response.json(summary()),
      "POST /api/auth/logout-all": () => response.promise,
    });
    const { location } = renderApp("/me");

    await userEvent.click(await screen.findByRole("button", { name: openerName }));
    const confirm = screen.getByRole("button", { name: confirmName });
    await userEvent.click(confirm);
    // 応答を待つあいだは「送信中…」にし、続けて押しても送らない
    expect(confirm.textContent).toBe("送信中…");
    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(confirm);
    expect(callsTo(fetchMock, "/api/auth/logout-all")).toHaveLength(1);

    response.resolve(Response.json({ ok: true }));
    await screen.findByRole("heading", { name: "ログイン", level: 1 });
    expect(location()).toBe("/login");
    expect(callsTo(fetchMock, "/api/auth/logout-all")).toHaveLength(1);
  });

  test("失敗したら、確認できなかったことを出してフォーカスを移す", async () => {
    mockApi({
      "GET /api/me/summary": () => Response.json(summary()),
      "POST /api/auth/logout-all": () =>
        Response.json({ ok: false, error: "internal_server_error" }, { status: 500 }),
    });
    const { location } = renderApp("/me");

    await userEvent.click(await screen.findByRole("button", { name: openerName }));
    await userEvent.click(screen.getByRole("button", { name: confirmName }));

    expect(await screen.findByText("ログアウトできたか確認できませんでした")).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement?.textContent).toContain(
        "ログアウトできたか確認できませんでした",
      ),
    );
    // 確認は閉じ、マイページに残る
    expect(screen.queryByText(question)).toBeNull();
    expect(location()).toBe("/me");
    expect(screen.getByRole("button", { name: openerName }).getAttribute("aria-disabled")).toBe(
      "false",
    );
  });

  test("通信が切れたときも、ログアウトできたか確認できなかったことを出す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockApi({
      "GET /api/me/summary": () => Response.json(summary()),
      "POST /api/auth/logout-all": () => {
        throw new TypeError("Failed to fetch");
      },
    });
    const { location } = renderApp("/me");

    await userEvent.click(await screen.findByRole("button", { name: openerName }));
    await userEvent.click(screen.getByRole("button", { name: confirmName }));
    expect(await screen.findByText("ログアウトできたか確認できませんでした")).toBeTruthy();
    expect(screen.getByText("もう一度お試しください。")).toBeTruthy();
    expect(location()).toBe("/me");
  });

  test("429（操作が多すぎる）なら、少し待つよう案内し、ログインしたままにする", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockApi({
      "GET /api/me/summary": () => Response.json(summary()),
      "POST /api/auth/logout-all": () =>
        Response.json({ ok: false, error: "rate_limited" }, { status: 429 }),
    });
    const { location } = renderApp("/me");

    await userEvent.click(await screen.findByRole("button", { name: openerName }));
    await userEvent.click(screen.getByRole("button", { name: confirmName }));
    expect(await screen.findByText("ログアウトできませんでした")).toBeTruthy();
    expect(
      screen.getByText("操作が多すぎます。少し待ってからもう一度お試しください。"),
    ).toBeTruthy();
    expect(location()).toBe("/me");
  });

  test("401 なら、ログインし直す案内を出す", async () => {
    mockApi({
      "GET /api/me/summary": () => Response.json(summary()),
      "POST /api/auth/logout-all": () =>
        Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
    });
    renderApp("/me");

    await userEvent.click(await screen.findByRole("button", { name: openerName }));
    await userEvent.click(screen.getByRole("button", { name: confirmName }));
    expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
    expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  });
});

test("運営に取り消された参加は、取り組み中のタスクの中に小見出しと一覧（タスクへのリンクと取り消された日）で出す", async () => {
  mockApi({
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          adminReleasedTasks: [
            {
              progressId: "p1",
              task: { id: "task-1", title: "部室の掃除" },
              // 日本時間では 12月19日
              releasedAt: "2026-12-18T15:05:00.000Z",
            },
          ],
        }),
      ),
  });
  renderApp("/me");

  const list = await screen.findByRole("list", { name: "運営に取り消された参加" });
  const card = screen
    .getByRole("heading", { level: 2, name: "取り組み中のタスク" })
    .closest("section")!;
  expect(card.contains(list)).toBe(true);
  expect(
    within(card).getByRole("heading", { level: 3, name: "運営に取り消された参加" }),
  ).toBeTruthy();
  const [row] = within(list).getAllByRole("listitem");
  expect(within(row!).getByRole("link", { name: "部室の掃除" }).getAttribute("href")).toBe(
    "/tasks/task-1",
  );
  expect(row!.textContent).toContain("取り消された日: 12月19日");
  // 取り組み中のタスクがないことの文は、そのまま出る
  expect(within(card).getByText("取り組み中のタスクはありません。")).toBeTruthy();
});

test("運営に取り消された参加が 0 件なら、小見出しごと出さない", async () => {
  mockApi({ "GET /api/me/summary": () => Response.json(summary()) });
  renderApp("/me");
  await screen.findByRole("heading", { level: 2, name: "取り組み中のタスク" });
  expect(screen.queryByRole("heading", { name: "運営に取り消された参加" })).toBeNull();
  expect(screen.queryByRole("list", { name: "運営に取り消された参加" })).toBeNull();
});

test("獲得履歴のタスク名は、取り消しの行も含めてタスクへのリンクになる。出会いの行はリンクにしない", async () => {
  mockApi({
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          history: {
            items: [
              entry("g3", {
                taskId: "t1",
                taskTitle: "部室の掃除",
                reason: "reversal",
                points: -10,
                reversesEntryId: "g2",
                reversedReason: "task",
              }),
              entry("g1", { taskTitle: "りんご さんと会った", reason: "encounter" }),
            ],
            nextCursor: null,
          },
        }),
      ),
  });
  renderApp("/me");
  const rows = within(await screen.findByRole("list", { name: "獲得履歴" })).getAllByRole(
    "listitem",
  );
  expect(within(rows[0]!).getByRole("link", { name: "『部室の掃除』" }).getAttribute("href")).toBe(
    "/tasks/t1",
  );
  expect(within(rows[1]!).queryByRole("link")).toBeNull();
});
