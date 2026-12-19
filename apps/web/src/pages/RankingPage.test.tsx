import type { RankingPeriod, RankingResponse, RisingResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { spokenText, visibleText } from "../../test/text";

// 日本時間の 2026-12-14（月）0:00 〜 2026-12-21（月）0:00 の手前
const week = { weekStart: "2026-12-13T15:00:00.000Z", nextWeekStart: "2026-12-20T15:00:00.000Z" };
const meAsPublic = publicUser(me.id, me.name);

function ranking(
  period: RankingPeriod,
  entries: RankingResponse["entries"],
  mine: RankingResponse["me"],
  truncated = false,
): RankingResponse {
  return { period, ...week, entries, truncated, me: mine };
}

const noRising: RisingResponse = { ...week, entries: [] };

test("同点は同じ順位で並び、自分の行には「あなた」が付き、上に自分の順位と合計が出る", async () => {
  mockApi({
    "GET /api/ranking": () =>
      Response.json(
        ranking(
          "week",
          [
            { rank: 1, user: publicUser("a", "あおい"), points: 30 },
            { rank: 1, user: meAsPublic, points: 30 },
            { rank: 3, user: publicUser("c", null), points: 10 },
          ],
          { rank: 1, points: 30 },
        ),
      ),
    "GET /api/ranking/rising": () => Response.json(noRising),
  });
  renderApp("/ranking");

  const list = await screen.findByRole("list", { name: "今週のランキング" });
  // タスクだけでなく、出会いのポイントも含む順位だと伝える
  expect(
    screen.getByText(
      "タスクのクリアや、メンバーとの出会いで獲得したポイントの順位です。同じポイントの人は同じ順位になります。",
    ),
  ).toBeTruthy();
  const rows = within(list).getAllByRole("listitem");
  // 行の文字にはアイコンの代わりの 1 文字も入るので、順位・名前・ポイントの並びで確かめる
  expect(rows).toHaveLength(3);
  // ポイントは、見える文字は「30pt」、読み上げでは「30ポイント」
  expect(visibleText(rows[0])).toMatch(/^1位.*あおい30pt$/);
  expect(spokenText(rows[0])).toMatch(/^1位.*あおい30ポイント$/);
  expect(visibleText(rows[1])).toMatch(/^1位.*自分あなた30pt$/);
  expect(spokenText(rows[1])).toMatch(/^1位.*自分あなた30ポイント$/);
  // 表示名がない人は GitHub のユーザー名
  expect(visibleText(rows[2])).toMatch(/^3位.*c-gh10pt$/);
  expect(spokenText(rows[2])).toMatch(/^3位.*c-gh10ポイント$/);
  expect(within(rows[0]!).queryByText("あなた")).toBeNull();
  // 名前はそのユーザーのページへのリンク
  expect(within(rows[0]!).getByRole("link", { name: "あおい" }).getAttribute("href")).toBe(
    "/users/a",
  );
  expect(screen.getByText("あなたの順位").nextElementSibling?.textContent).toBe("1位");
  expect(visibleText(screen.getByText("あなたの今週の合計").nextElementSibling)).toBe("30pt");
  expect(screen.getByText("期間: 12月14日（月）〜12月20日（日）（日本時間）")).toBeTruthy();
  // 上限で切っていなければ、案内は出さない
  expect(screen.queryByText(/人までを表示しています/)).toBeNull();
});

test("上限で切ったときは、一覧の下に上位で切ったことを出し、一覧に載らない自分の順位も出す", async () => {
  mockApi({
    "GET /api/ranking": () =>
      Response.json(
        ranking(
          "total",
          [{ rank: 1, user: publicUser("a", "あおい"), points: 30 }],
          { rank: 250, points: 1 },
          true,
        ),
      ),
    "GET /api/ranking/rising": () => Response.json(noRising),
  });
  renderApp("/ranking?period=total");

  const list = await screen.findByRole("list", { name: "累計のランキング" });
  const note = screen.getByText("上位 200 人までを表示しています。");
  expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.getByText("あなたの順位").nextElementSibling?.textContent).toBe("250位");
});

test("順位がない（合計 0 以下）ときは「なし」を出し、だれも載っていなければその旨を出す", async () => {
  mockApi({
    "GET /api/ranking": () => Response.json(ranking("week", [], { rank: null, points: -10 })),
    "GET /api/ranking/rising": () => Response.json(noRising),
  });
  renderApp("/ranking");

  expect(await screen.findByText("今週はまだ、ポイントを獲得した人がいません。")).toBeTruthy();
  expect(screen.getByText("あなたの順位").nextElementSibling?.textContent).toBe("なし");
  expect(visibleText(screen.getByText("あなたの今週の合計").nextElementSibling)).toBe("-10pt");
  expect(spokenText(screen.getByText("あなたの今週の合計").nextElementSibling)).toBe(
    "マイナス10ポイント",
  );
  expect(screen.queryByRole("list", { name: "今週のランキング" })).toBeNull();
});

test("「累計」を押すと period=total で読み込み直し、URL のクエリでも累計を開ける", async () => {
  const fetchMock = mockApi({
    "GET /api/ranking": (url) => {
      const period = url.searchParams.get("period") as RankingPeriod;
      const points = period === "total" ? 500 : 20;
      return Response.json(
        ranking(period, [{ rank: 1, user: publicUser("a", "あおい"), points }], {
          rank: null,
          points: 0,
        }),
      );
    },
    "GET /api/ranking/rising": () => Response.json(noRising),
  });
  renderApp("/ranking");

  expect(await screen.findByText("20pt")).toBeTruthy();
  expect(screen.getByRole("link", { name: "今週" }).getAttribute("aria-current")).toBe("page");

  await userEvent.click(screen.getByRole("link", { name: "累計" }));
  expect(await screen.findByText("500pt")).toBeTruthy();
  expect(screen.getByRole("list", { name: "累計のランキング" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "累計" }).getAttribute("aria-current")).toBe("page");
  // 累計には週の期間を出さない
  expect(screen.queryByText(/^期間:/)).toBeNull();
  expect(callsTo(fetchMock, "/api/ranking").map((url) => url.searchParams.get("period"))).toEqual([
    "week",
    "total",
  ]);
});

test("急上昇は、伸びた点数と今週の合計を出す", async () => {
  mockApi({
    "GET /api/ranking": () => Response.json(ranking("week", [], { rank: null, points: 0 })),
    "GET /api/ranking/rising": () =>
      Response.json({
        ...week,
        entries: [
          { user: publicUser("a", "あおい"), gain: 40, weekPoints: 50, lastWeekPoints: 10 },
          { user: publicUser("b", "ぼたん"), gain: 15, weekPoints: 15, lastWeekPoints: 0 },
        ],
      } satisfies RisingResponse),
  });
  renderApp("/ranking");

  const list = await screen.findByRole("list", { name: "急上昇" });
  const rows = within(list).getAllByRole("listitem");
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toContain("あおい");
  expect(rows[0]!.textContent).toContain("+40pt");
  expect(rows[0]!.textContent).toContain("今週の合計 50pt");
  expect(within(rows[1]!).getByRole("link", { name: "ぼたん" }).getAttribute("href")).toBe(
    "/users/b",
  );
  // 急上昇は今週の基準なので、今週の期間を出す
  expect(screen.getByText("今週: 12月14日（月）〜12月20日（日）（日本時間）")).toBeTruthy();
});

test("急上昇の人がいなければ、その旨を出す", async () => {
  mockApi({
    "GET /api/ranking": () => Response.json(ranking("week", [], { rank: null, points: 0 })),
    "GET /api/ranking/rising": () => Response.json(noRising),
  });
  renderApp("/ranking");

  expect(await screen.findByText("今週は、まだ急上昇の人はいません。")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "急上昇" })).toBeNull();
});

test("急上昇を読み込めなくても、ランキングは出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/ranking": () =>
      Response.json(
        ranking("week", [{ rank: 1, user: publicUser("a", "あおい"), points: 5 }], {
          rank: null,
          points: 0,
        }),
      ),
    "GET /api/ranking/rising": () => new Response(null, { status: 500 }),
  });
  renderApp("/ranking");

  expect(await screen.findByText("急上昇を読み込めませんでした")).toBeTruthy();
  expect(await screen.findByRole("list", { name: "今週のランキング" })).toBeTruthy();
});

test.each([
  ["成功", () => Response.json(ranking("week", [], { rank: null, points: 0 }))],
  ["失敗", () => new Response(null, { status: 500 })],
])(
  "期間を切り替えたあとに、前の期間の応答（%s）が遅れて届いても、表示は新しい期間のまま",
  async (_, late) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const week = deferred<Response>();
    mockApi({
      "GET /api/ranking": (url) =>
        url.searchParams.get("period") === "week"
          ? week.promise
          : Response.json(
              ranking("total", [{ rank: 1, user: publicUser("a", "あおい"), points: 500 }], {
                rank: null,
                points: 0,
              }),
            ),
      "GET /api/ranking/rising": () => Response.json(noRising),
    });
    renderApp("/ranking");

    await userEvent.click(await screen.findByRole("link", { name: "累計" }));
    expect(await screen.findByRole("list", { name: "累計のランキング" })).toBeTruthy();

    week.resolve(late());
    // 古い応答の処理が終わるのを待ってから確かめる
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByRole("list", { name: "累計のランキング" })).toBeTruthy();
    expect(screen.getByText("500pt")).toBeTruthy();
    expect(screen.queryByText("ランキングを読み込めませんでした")).toBeNull();
    expect(screen.queryByText("今週はまだ、ポイントを獲得した人がいません。")).toBeNull();
  },
);
