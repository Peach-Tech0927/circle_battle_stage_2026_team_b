import type { RankingResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { callsTo, me, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { spokenText, visibleText } from "../../test/text";

// ホーム（/）の、今週のランキングの小窓。みんなの獲得は TimelineSection.test.tsx で確かめる。

const week = { weekStart: "2026-12-13T15:00:00.000Z", nextWeekStart: "2026-12-20T15:00:00.000Z" };

function weekRanking(entries: RankingResponse["entries"]): RankingResponse {
  return { period: "week", ...week, entries, truncated: false, me: { rank: null, points: 0 } };
}

const emptyTimeline = () => Response.json({ items: [], nextCursor: null });

test("ホームには、あいさつの帯を出さず、自分の数字（/api/me/summary）も読まない", async () => {
  // /api/me/summary は用意しない。読んでいないことは、下の callsTo で確かめる
  const fetchMock = mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
  });
  renderApp("/");

  expect(await screen.findByText("今週はまだ、ポイントを獲得した人がいません。")).toBeTruthy();
  expect(await screen.findByText(/まだ、だれもポイントを獲得していません/)).toBeTruthy();
  expect(screen.queryByRole("region", { name: "あいさつ" })).toBeNull();
  expect(screen.queryByText("おかえりなさい")).toBeNull();
  expect(callsTo(fetchMock, "/api/me/summary")).toHaveLength(0);
});

test("今週のランキングの小窓に上位 3 人を出し、自分の行には「あなた」と書く", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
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
    "GET /api/ranking": () => Response.json({ ok: false, error: "x" }, { status: 500 }),
  });
  renderApp("/");

  expect(await screen.findByText("ランキングを読み込めませんでした。")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("今週まだだれも獲得していなければ、小窓にそう書き、今週の期間も出す", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
  });
  renderApp("/");

  expect(await screen.findByText("今週はまだ、ポイントを獲得した人がいません。")).toBeTruthy();
  const panel = screen.getByRole("complementary", { name: "今週のランキング" });
  expect(panel.textContent).toContain("12月14日（月）〜12月20日（日）");
});

test("タスクの一覧への入口を出す", async () => {
  mockApi({
    "GET /api/timeline": emptyTimeline,
    "GET /api/ranking": () => Response.json(weekRanking([])),
  });
  renderApp("/");
  const link = await screen.findByRole("link", { name: "タスクを探す" });
  expect(link.getAttribute("href")).toBe("/tasks");
});
