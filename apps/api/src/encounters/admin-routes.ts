import {
  ADMIN_ENCOUNTER_PAGE_SIZE,
  adminEncounterCancelResponseSchema,
  adminEncounterGrantResponseSchema,
  adminEncountersResponseSchema,
} from "@app/shared";
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { toPageBy } from "../points/queries";
import { cursorOf, validPageQuery } from "../points/validate";
import { isUniqueError } from "../tasks/admin-approval-routes";
import { cancelEncounter, grantAll } from "./grant";
import {
  type EncounterSelectRow,
  selectEncounterPage,
  selectPendingCount,
  toAdminEncounter,
} from "./queries";

// 運営の出会いの一覧・付与・取り消し（/api/admin/encounters）。
// 付与しても Discord のメンバー向けチャンネルには送らない（今の通知はタスクの承認用の文面で、出会いは 1 回のボタンで何件も付くため）。

export const adminEncounterRoutes = new Hono<AppEnv>()

  // 出会いを新しい順に 50 件ずつ。最初のページには、未付与の件数（全体）も入れる
  .get("/", validPageQuery, async (c) => {
    const cursor = cursorOf(c.req.valid("query"));
    const db = c.env.DB;
    // 一覧と件数を同じ時点から読む
    const [page, count] = await db.batch([
      selectEncounterPage(db, cursor),
      ...(cursor ? [] : [selectPendingCount(db)]),
    ]);
    const rows = (page?.results ?? []) as EncounterSelectRow[];
    const { items, nextCursor } = toPageBy(rows, ADMIN_ENCOUNTER_PAGE_SIZE, (row) => ({
      createdAt: row.met_at,
      id: row.id,
    }));
    const pendingCount = count ? Number((count.results[0] as { count: number }).count) : null;
    return c.json(
      adminEncountersResponseSchema.parse({
        items: items.map(toAdminEncounter),
        nextCursor,
        pendingCount,
      }),
      200,
    );
  })

  // 未付与で取り消していない出会いの全部に、ポイントを付ける。0 件でも 200
  .post("/grant", async (c) => {
    // requireAdmin を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    try {
      const grantedCount = await grantAll(c.env.DB, {
        adminId: admin.id,
        now: new Date().toISOString(),
      });
      return c.json(adminEncounterGrantResponseSchema.parse({ ok: true, grantedCount }), 200);
    } catch (error) {
      // dedupe_key の一意の索引に当たったときも、ここで 500 にする（grant.ts の insertGrantSql を参照）。batch ごと取り消されている
      console.error("出会いのポイントの付与に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 出会いを取り消す。付与済みなら、2 人にマイナスの行を足す。取り消したあとは、同じ日でも記録し直せる
  .post("/:encounterId/cancel", async (c) => {
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    try {
      const outcome = await cancelEncounter(c.env.DB, {
        encounterId: c.req.param("encounterId"),
        adminId: admin.id,
        now: new Date().toISOString(),
      });
      if (outcome.kind === "not_found") return c.json({ ok: false, error: "not_found" }, 404);
      if (outcome.kind === "already_cancelled") {
        return c.json({ ok: false, error: "already_cancelled" }, 409);
      }
      return c.json(
        adminEncounterCancelResponseSchema.parse({
          ok: true,
          encounter: toAdminEncounter(outcome.encounter),
        }),
        200,
      );
    } catch (error) {
      // 同時に取り消して reverses_entry_id（か dedupe_key）がぶつかった場合。batch ごと取り消されている
      if (isUniqueError(error)) return c.json({ ok: false, error: "already_cancelled" }, 409);
      console.error("出会いの取り消しに失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  });
