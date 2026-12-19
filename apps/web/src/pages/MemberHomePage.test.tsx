import type { ActiveTask, MySummaryResponse, RankingResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, me, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { spokenText, visibleText } from "../../test/text";

// ホーム（/）の、あいさつの帯と今週のランキングの小窓。みんなの獲得は TimelineSection.test.tsx で確かめる。

const week = { weekStart: "2026-12-13T15:00:00.000Z", nextWeekStart: "2026-12-20T15:00:00.000Z" };

function active(progressId: string, status: ActiveTask["status"]): ActiveTask {
  return {
    progressId,
    status,
    joinedAt: "2026-12-18T00:00:00.000Z",
    task: {
      id: `t-${progressId}`,
      title: "タスク",
      type: "contribution",
      rewardPoints: 10,
      status: "open",
    },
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

function weekRanking(entries: RankingResponse["entries"]): RankingResponse {
  return { period: "week", ...week, entries, truncated: false, me: { rank: null, points: 0 } };
}

const emptyTimeline = () => Response.json({ items: [], nextCursor: null });

test("あいさつに今週の順位と、今週・累計のポイント、参加中・承認待ちの件数を出す", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
    "GET /api/me/summary": () =>
      Response.json(
        summary({
          weekPoints: 35,
          totalPoints: 120,
          weekRank: 2,
          activeTasks: [
            active("p1", "in_progress"),
            active("p2", "submitted"),
            active("p3", "submitted"),
          ],
        }),
      ),
  });
  renderApp("/");

  const greeting = await screen.findByRole("region", { name: "あいさつ" });
  expect(await within(greeting).findByText("自分 さん、今週は 2位 です")).toBeTruthy();
  const stat = (label: string) =>
    within(greeting).getByText(label, { selector: "dt" }).nextElementSibling;
  // ポイントは、見える文字は「35pt」、読み上げでは「35ポイント」。件数はそのまま
  expect(visibleText(stat("今週"))).toBe("35pt");
  expect(spokenText(stat("今週"))).toBe("35ポイント");
  expect(visibleText(stat("累計"))).toBe("120pt");
  expect(spokenText(stat("累計"))).toBe("120ポイント");
  expect(stat("参加中")?.textContent).toBe("1件");
  expect(stat("承認待ち")?.textContent).toBe("2件");
  expect(within(greeting).getByRole("link", { name: "タスクを見る" }).getAttribute("href")).toBe(
    "/tasks",
  );
  // 運営ではないので、タスク作成の入口は出さない
  expect(within(greeting).queryByRole("link", { name: "タスク作成" })).toBeNull();
});

test("今週の順位がないときは、順位の文を出さない", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
    "GET /api/me/summary": () => Response.json(summary()),
  });
  renderApp("/");

  const greeting = await screen.findByRole("region", { name: "あいさつ" });
  await within(greeting).findByText("今週", { selector: "dt" });
  expect(within(greeting).getByText("自分 さん")).toBeTruthy();
  expect(greeting.textContent).not.toContain("位 です");
});

test("運営の人には、あいさつにタスク作成の入口を出す", async () => {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }),
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
    "GET /api/me/summary": () => Response.json(summary()),
  });
  renderApp("/");

  const link = await screen.findByRole("link", { name: "タスク作成" });
  expect(link.getAttribute("href")).toBe("/admin/tasks/new");
});

test("数字を読み込めなくても、目立つエラーにはせず、あいさつとやり直しのボタンを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
    "GET /api/me/summary": () =>
      Response.json({ ok: false, error: "internal_server_error" }, { status: 500 }),
  });
  renderApp("/");

  expect(await screen.findByText("あなたのポイントを読み込めませんでした。")).toBeTruthy();
  expect(screen.getByRole("button", { name: "もう一度読み込む" })).toBeTruthy();
  expect(screen.getByText("自分 さん")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("今週のランキングの小窓に上位 3 人を出し、自分の行には「あなた」と書く", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/me/summary": () => Response.json(summary()),
    "GET /api/ranking": (url) => {
      expect(url.searchParams.get("period")).toBe("week");
      return Response.json(
        weekRanking([
          { rank: 1, user: publicUser("a", "あおい"), points: 50 },
          { rank: 2, user: publicUser(me.id, me.name), points: 30 },
          { rank: 3, user: publicUser("c", "ちひろ"), points: 20 },
          { rank: 4, user: publicUser("d", "だいち"), points: 10 },
        ]),
      );
    },
  });
  renderApp("/");

  const list = await screen.findByRole("list", { name: "今週のランキングの上位" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(3);
  // 名前の前には、アイコン代わりの 1 文字目も入る
  // 順位の「位」は読み上げ用にだけ置いている
  expect(visibleText(rows[0])).toMatch(/^1.*あおい50pt$/);
  expect(spokenText(rows[0])).toMatch(/^1位.*あおい50ポイント$/);
  expect(visibleText(rows[1])).toMatch(/^2.*自分（あなた）30pt$/);
  expect(spokenText(rows[1])).toMatch(/^2位.*自分（あなた）30ポイント$/);
  expect(screen.queryByText("だいち")).toBeNull();
  expect(screen.getByRole("link", { name: "ランキングを見る" }).getAttribute("href")).toBe(
    "/ranking",
  );
});

test("ランキングを読み込めなくても、目立つエラーにはせず、短い文だけを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/me/summary": () => Response.json(summary()),
    "GET /api/ranking": () => Response.json({ ok: false, error: "x" }, { status: 500 }),
  });
  renderApp("/");

  expect(await screen.findByText("ランキングを読み込めませんでした。")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("今週まだだれも獲得していなければ、小窓にそう書き、今週の期間も出す", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/me/summary": () => Response.json(summary()),
    "GET /api/ranking": () => Response.json(weekRanking([])),
  });
  renderApp("/");

  expect(await screen.findByText("今週はまだ、ポイントを獲得した人がいません。")).toBeTruthy();
  const panel = screen.getByRole("complementary", { name: "今週のランキング" });
  expect(panel.textContent).toContain("12月14日（月）〜12月20日（日）");
});

test("数字の読み込みに失敗したあと「もう一度読み込む」を押すと、読み直して数字を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  const fetchMock = mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
    "GET /api/me/summary": () =>
      fail
        ? Response.json({ ok: false, error: "internal_server_error" }, { status: 500 })
        : Response.json(summary({ weekPoints: 15 })),
  });
  renderApp("/");

  await screen.findByText("あなたのポイントを読み込めませんでした。");
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));

  const greeting = screen.getByRole("region", { name: "あいさつ" });
  expect(
    visibleText((await within(greeting).findByText("今週", { selector: "dt" })).nextElementSibling),
  ).toBe("15pt");
  expect(callsTo(fetchMock, "/api/me/summary")).toHaveLength(2);
});
