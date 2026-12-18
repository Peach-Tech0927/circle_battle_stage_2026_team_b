import type { RankingResponse } from "@app/shared";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { expect, test } from "vitest";
import { pointEntries } from "../src/db/schema";
import { insertReversal, loginAsMember, send } from "./helpers";
import { grantTo } from "./points-helpers";

// 累計のランキング（/api/ranking?period=total）。
// 累計は全期間の行を数えるので、ほかのテストの行が混ざらないようファイルを分け、テストも 1 つにしている

test("累計: 全期間の合計で並べ、同点は同じ順位で次を飛ばし、合計 0 以下の人は載らない", async () => {
  const viewer = await loginAsMember();
  const a = await loginAsMember();
  const b = await loginAsMember();
  const c = await loginAsMember();
  const zero = await loginAsMember();
  const minus = await loginAsMember();

  // 何年も前の行も累計には入る
  await grantTo(a.user.id, 10, "2020-01-01T00:00:00.000Z");
  await grantTo(a.user.id, 20, "2026-06-01T00:00:00.000Z");
  await grantTo(b.user.id, 30, "2025-03-01T00:00:00.000Z");
  await grantTo(c.user.id, 15, "2026-01-01T00:00:00.000Z");
  const reversed = await grantTo(c.user.id, 5, "2026-01-02T00:00:00.000Z");
  await insertReversal(reversed, { createdAt: "2026-01-03T00:00:00.000Z" });
  await grantTo(viewer.user.id, 15, "2026-02-01T00:00:00.000Z");
  const g = await grantTo(zero.user.id, 10, "2026-01-01T00:00:00.000Z");
  await insertReversal(g, { createdAt: "2026-01-02T00:00:00.000Z" });
  // 運営の修正（adjustment）でマイナスになった人。作る API はまだないので、DB に直接入れる
  await drizzle(env.DB)
    .insert(pointEntries)
    .values({
      id: crypto.randomUUID(),
      userId: minus.user.id,
      points: -5,
      reason: "adjustment",
      taskTitle: "",
      dedupeKey: `adjust:${crypto.randomUUID()}`,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

  const res = await send("GET", "/api/ranking?period=total", viewer.cookie);
  expect(res.status).toBe(200);
  const ranking = (await res.json()) as RankingResponse;
  const [first, second] = [a.user.id, b.user.id].sort();
  const [third, fourth] = [c.user.id, viewer.user.id].sort();
  expect(ranking.entries.map((e) => [e.rank, e.user.id, e.points])).toEqual([
    [1, first, 30],
    [1, second, 30],
    [3, third, 15],
    [3, fourth, 15],
  ]);
  expect(ranking.me).toEqual({ rank: 3, points: 15 });

  // 載っていない人の自分の順位は null
  for (const [who, points] of [
    [zero, 0],
    [minus, -5],
  ] as const) {
    const mine = await send("GET", "/api/ranking?period=total", who.cookie);
    expect(((await mine.json()) as RankingResponse).me).toEqual({ rank: null, points });
  }
});
