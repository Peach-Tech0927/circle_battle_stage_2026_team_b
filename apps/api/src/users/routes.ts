import {
  encounterGrantsQuerySchema,
  encounterGrantsResponseSchema,
  myHistoryResponseSchema,
  mySummaryResponseSchema,
  userHistoryResponseSchema,
  userProfileResponseSchema,
} from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { users } from "../db/schema";
import { selectEncounterGrants } from "../encounters/queries";
import { adminReleaseSince, selectAdminReleasedTasks } from "../tasks/admin-release";
import type { AppEnv } from "../env";
import {
  decodeCursor,
  selectActiveTasks,
  selectMyHistory,
  selectPublicHistory,
  selectStanding,
  toPage,
} from "../points/queries";
import { cursorOf, validPageQuery, validQuery } from "../points/validate";
import { weekRange } from "../points/week";

/**
 * マイページ用（/api/me）。ログイン中の本人のポイント・取り組み中のタスク・獲得履歴。
 * ログイン状態の確認は /api/auth/me が受け持ち、こちらはポイントまわりだけを返す
 */
export const meRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // 合計・順位・取り組み中のタスク・運営に取り消された参加・獲得履歴の最初のページ
  .get("/summary", async (c) => {
    // requireUser を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const db = drizzle(c.env.DB);
    const now = new Date();
    const week = weekRange(now);
    // 合計と履歴が食い違わないよう、同じ時点の台帳から読む
    const [[standing], activeTasks, adminReleasedTasks, history] = await db.batch([
      selectStanding(db, user.id, week),
      selectActiveTasks(db, user.id),
      // 運営に外された参加の知らせ（#65）。理由は返さない
      selectAdminReleasedTasks(db, user.id, adminReleaseSince(now.toISOString())),
      selectMyHistory(db, user.id, undefined),
    ]);
    // standing.user はほかの人向けの項目だけなので、本人の情報（運営かどうかも含む）で上書きする
    const response = mySummaryResponseSchema.parse({
      ...standing,
      user,
      activeTasks,
      adminReleasedTasks,
      history: toPage(history),
    });
    return c.json(response, 200);
  })

  // 獲得履歴の続き。本人には取り消しと取り消された獲得も見せる
  .get("/history", validPageQuery, async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const rows = await selectMyHistory(drizzle(c.env.DB), user.id, cursorOf(c.req.valid("query")));
    const response = myHistoryResponseSchema.parse(toPage(rows));
    return c.json(response, 200);
  })

  // お祝い。本人の、出会いの付与のうち after より後に付いて、取り消されていないもの。古い順に 20 件まで。
  // ホームが 5 秒おきに呼ぶので、本人の行だけを索引で読む（encounters/queries.ts の selectEncounterGrants）
  .get("/encounter-grants", validQuery(encounterGrantsQuerySchema, "invalid_cursor"), async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const { after } = c.req.valid("query");
    const page = await selectEncounterGrants(
      c.env.DB,
      user.id,
      after === undefined ? undefined : decodeCursor(after),
      new Date(),
    );
    return c.json(encounterGrantsResponseSchema.parse(page), 200);
  });

/**
 * ほかのユーザーのページ用（/api/users）。#28 の 6 節で決めた項目だけを返す。
 * 本人の ID を指定しても、ほかの人から見える形で返す（本人用は /api/me）
 */
export const userRoutes = new Hono<AppEnv>()
  .use(requireUser)

  .get("/:userId", async (c) => {
    const userId = c.req.param("userId");
    const db = drizzle(c.env.DB);
    const week = weekRange(new Date());
    // ユーザーがいなければ standing は空になる
    const [[standing], history] = await db.batch([
      selectStanding(db, userId, week),
      selectPublicHistory(db, userId, undefined),
    ]);
    if (!standing) return c.json({ ok: false, error: "not_found" }, 404);
    const response = userProfileResponseSchema.parse({
      ...standing,
      history: toPage(history),
    });
    return c.json(response, 200);
  })

  // 獲得履歴の続き。有効な獲得だけ
  .get("/:userId/history", validPageQuery, async (c) => {
    const userId = c.req.param("userId");
    const db = drizzle(c.env.DB);
    const [found, rows] = await db.batch([
      db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1),
      selectPublicHistory(db, userId, cursorOf(c.req.valid("query"))),
    ]);
    if (found.length === 0) return c.json({ ok: false, error: "not_found" }, 404);
    const response = userHistoryResponseSchema.parse(toPage(rows));
    return c.json(response, 200);
  });
