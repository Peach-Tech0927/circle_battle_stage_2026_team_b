import { LIST_LIMIT, type RankingResponse } from "@app/shared";
import { afterEach, expect, test, vi } from "vitest";
import { pointEntries, users } from "../src/db/schema";
import { type LoggedIn, insertMany, loginAsMember, send } from "./helpers";
import { freezeTime } from "./points-helpers";

// ランキング（GET /api/ranking）の件数の上限と、一覧に載らない本人の順位（#48）。
// 累計は全期間の行を数えるので、ほかのテストの行が混ざらないようファイルを分け、テストも 1 つにしている。
// 台帳の行は、タスクや進捗を作らずに済む運営の修正（adjustment）として直接入れる

afterEach(() => {
  vi.useRealTimers();
});

/** いま（2026-06-10（水）12:00 JST）。今週は 2026-06-08（月）0:00 JST から */
const NOW = "2026-06-10T03:00:00.000Z";
const THIS_WEEK = "2026-06-09T00:00:00.000Z";
const LONG_AGO = "2025-01-01T00:00:00.000Z";

/**
 * まとめて作るユーザーの ID。同点の中の並びは ID 順なので、login() の UUID（16 進の 2 文字目）より
 * 必ず前に並ぶよう「0-」で始める
 */
const bulkId = (i: number) => `0-rank-${String(i).padStart(4, "0")}`;

let nextGithubId = 2_000_000;

/** 台帳の 1 行（運営の修正） */
const entry = (userId: string, points: number, createdAt: string) => {
  const id = crypto.randomUUID();
  return {
    id,
    userId,
    points,
    reason: "adjustment" as const,
    taskTitle: "",
    dedupeKey: `adjust:${id}`,
    createdAt,
  };
};

async function rankingOf(period: "week" | "total", who: LoggedIn) {
  const res = await send("GET", `/api/ranking?period=${period}`, who.cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as RankingResponse;
}

test("上位から上限まで返し、200 位の境目の同点や圏外でも、本人の順位は全体から求める（今週・累計）", async () => {
  freezeTime(NOW);
  const viewer = await loginAsMember();
  const low = await loginAsMember();

  // 上限ちょうどの 200 人。0 〜 198 番目は 1000 − i 点、199 番目は 500 点
  const points = (i: number) => (i < LIST_LIMIT - 1 ? 1000 - i : 500);
  const now = new Date().toISOString();
  await insertMany(
    users,
    Array.from({ length: LIST_LIMIT }, (_, i) => {
      const githubId = nextGithubId++;
      return {
        id: bulkId(i),
        githubId,
        githubUsername: `bulk-${githubId}`,
        createdAt: now,
        updatedAt: now,
      };
    }),
  );
  await insertMany(
    pointEntries,
    Array.from({ length: LIST_LIMIT }, (_, i) => entry(bulkId(i), points(i), THIS_WEEK)),
  );

  for (const period of ["week", "total"] as const) {
    const ranking = await rankingOf(period, viewer);
    expect(ranking.truncated).toBe(false);
    expect(ranking.entries).toHaveLength(LIST_LIMIT);
    // 合計 0 の本人は、これまでどおり順位なし
    expect(ranking.me).toEqual({ rank: null, points: 0 });
  }

  // 本人が 199 番目と同点の 500 点になり、201 人目になる。同点の中は ID 順なので、一覧からは本人が外れる
  await insertMany(pointEntries, [entry(viewer.user.id, 500, THIS_WEEK)]);
  for (const period of ["week", "total"] as const) {
    const ranking = await rankingOf(period, viewer);
    expect(ranking.truncated).toBe(true);
    expect(ranking.entries).toHaveLength(LIST_LIMIT);
    // 並びは合計の多い順のまま
    expect(ranking.entries.map((e) => e.user.id)).toEqual(
      Array.from({ length: LIST_LIMIT }, (_, i) => bulkId(i)),
    );
    expect(ranking.entries.at(-1)).toMatchObject({ rank: LIST_LIMIT, points: 500 });
    expect(ranking.entries.some((e) => e.user.id === viewer.user.id)).toBe(false);
    // 一覧に載らなくても、同点の 200 位
    expect(ranking.me).toEqual({ rank: LIST_LIMIT, points: 500 });
  }

  // 今週は 1 点だけ（圏外）、累計では去年の分も入って 1 位になる人
  await insertMany(pointEntries, [
    entry(low.user.id, 1, THIS_WEEK),
    entry(low.user.id, 2000, LONG_AGO),
  ]);
  const week = await rankingOf("week", low);
  // 自分より多い人が 201 人いるので 202 位
  expect(week.me).toEqual({ rank: LIST_LIMIT + 2, points: 1 });
  expect(week.entries.some((e) => e.user.id === low.user.id)).toBe(false);
  const total = await rankingOf("total", low);
  expect(total.me).toEqual({ rank: 1, points: 2001 });
  expect(total.entries[0]).toMatchObject({ rank: 1, points: 2001, user: { id: low.user.id } });
  expect(total.truncated).toBe(true);
});
