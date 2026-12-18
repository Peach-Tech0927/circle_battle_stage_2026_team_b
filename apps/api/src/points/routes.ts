import {
  rankingQuerySchema,
  rankingResponseSchema,
  risingResponseSchema,
  timelineResponseSchema,
} from "@app/shared";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import type { AppEnv } from "../env";
import { selectRanking, selectRising, selectStanding, selectTimeline, toPage } from "./queries";
import { cursorOf, validPageQuery, validQuery } from "./validate";
import { weekRange } from "./week";

/** ランキングと急上昇（/api/ranking） */
export const rankingRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // ランキング。period=week は今週、period=total は累計
  .get("/", validQuery(rankingQuerySchema, "invalid_period"), async (c) => {
    const { period } = c.req.valid("query");
    // requireUser を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const db = drizzle(c.env.DB);
    const week = weekRange(new Date());
    // 一覧と本人の合計を同じ時点の台帳から読む
    const [entries, [standing]] = await db.batch([
      selectRanking(db, period, week),
      selectStanding(db, user.id, week),
    ]);
    const myPoints = (period === "week" ? standing?.weekPoints : standing?.totalPoints) ?? 0;
    // 一覧には合計 1 以上の全員が載るので、本人の順位は一覧から引ける
    const myRank = entries.find((entry) => entry.user.id === user.id)?.rank ?? null;
    const response = rankingResponseSchema.parse({
      period,
      weekStart: week.weekStart,
      nextWeekStart: week.nextWeekStart,
      entries,
      me: { rank: myRank, points: myPoints },
    });
    return c.json(response, 200);
  })

  // 急上昇。今週の合計 − 先週の合計 が大きい順に 3 人
  .get("/rising", async (c) => {
    const week = weekRange(new Date());
    const rows = await selectRising(drizzle(c.env.DB), week);
    const response = risingResponseSchema.parse({
      weekStart: week.weekStart,
      nextWeekStart: week.nextWeekStart,
      entries: rows.map((row) => ({ ...row, gain: row.weekPoints - row.lastWeekPoints })),
    });
    return c.json(response, 200);
  });

/** タイムライン（/api/timeline）。全員の有効な獲得を新しい順に 30 件ずつ */
export const timelineRoutes = new Hono<AppEnv>()
  .use(requireUser)

  .get("/", validPageQuery, async (c) => {
    const rows = await selectTimeline(drizzle(c.env.DB), cursorOf(c.req.valid("query")));
    const response = timelineResponseSchema.parse(toPage(rows));
    return c.json(response, 200);
  });
