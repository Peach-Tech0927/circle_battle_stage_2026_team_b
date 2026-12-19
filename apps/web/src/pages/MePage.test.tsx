import type { MyHistoryItem, MySummaryResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test } from "vitest";
import { callsTo, me, mockApi, renderApp } from "../../test/fake-api";

function entry(id: string, fields: Partial<MyHistoryItem> = {}): MyHistoryItem {
  return {
    id,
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
  expect(rows[0]!.textContent).toContain("-20pt");
  // ふつうの獲得には、取り消しのラベルが付かない
  expect(within(rows[1]!).queryByText(/取り消し/)).toBeNull();
  expect(rows[1]!.textContent).toContain("+10pt");
  // あとで取り消された獲得: 「取り消し済み」のラベルと説明
  expect(within(rows[2]!).getByText("取り消し済み")).toBeTruthy();
  expect(within(rows[2]!).getByText("この獲得は、あとで承認が取り消されました。")).toBeTruthy();

  expect(standing("累計")?.textContent).toBe("10pt順位: 4位");
  // 今週の合計はマイナスになりうる。順位がなければ「—」
  expect(standing("今週")?.textContent).toBe("-10pt順位: —");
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

test("順位がなければ「—」を出し、取り組み中のタスクがなければその旨を出す", async () => {
  mockApi({ "GET /api/me/summary": () => Response.json(summary()) });
  renderApp("/me");

  expect(await screen.findByText("取り組み中のタスクはありません。")).toBeTruthy();
  expect(standing("累計")?.textContent).toBe("0pt順位: —");
  expect(standing("今週")?.textContent).toBe("0pt順位: —");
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
