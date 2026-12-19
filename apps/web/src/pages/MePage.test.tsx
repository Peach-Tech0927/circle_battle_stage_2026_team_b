import type { MyHistoryItem, MySummaryResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { callsTo, me, mockApi, renderApp } from "../../test/fake-api";
import { spokenText, visibleText } from "../../test/text";

function entry(id: string, fields: Partial<MyHistoryItem> = {}): MyHistoryItem {
  return {
    id,
    taskTitle: `タスク${id}`,
    points: 10,
    createdAt: "2026-12-19T09:30:00.000Z",
    reason: "task",
    reversed: false,
    reversesEntryId: null,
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
