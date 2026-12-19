import { adminAnnouncementSchema, announcementInputSchema } from "@app/shared";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { jsonBodyLimit } from "../body-limit";
import { notificationReads, notifications } from "../db/schema";
import { notifyAnnouncementPublished, runAfterResponse } from "../discord/notify";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";

// 運営が手で書くお知らせの作成・編集・削除（/api/admin/notifications、#61）。
// 運営の全員が、ほかの運営が書いたものも操作できる。編集と削除は announcement の行だけで、自動の通知は 404。
// 編集は後から送ったほうが勝つ（edit_conflict は作らない。項目が 2 つで、項目どうしの決まりもないため）

/** 運営向けの応答に返す列。書いた運営（created_by）は返さない（使う画面がない） */
const announcementColumns = {
  id: notifications.id,
  title: notifications.title,
  body: notifications.body,
  createdAt: notifications.createdAt,
  updatedAt: notifications.updatedAt,
};

/** 編集・削除の対象。手で書いたお知らせだけ */
const isAnnouncement = (id: string) =>
  and(eq(notifications.id, id), eq(notifications.kind, "announcement"));

export const adminNotificationRoutes = new Hono<AppEnv>()

  // お知らせの作成。保存した時点で全員に出る。書いた本人には、最初から既読の扱いにする
  .post("/", jsonBodyLimit, jsonInput(announcementInputSchema), async (c) => {
    // requireAdmin を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    const input = c.req.valid("json");
    const db = drizzle(c.env.DB);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    try {
      // 「自分が出したもの」は、作成と同じ batch で作成者の既読の行を入れて既読にする
      const [[created]] = await db.batch([
        db
          .insert(notifications)
          .values({
            id,
            kind: "announcement",
            title: input.title,
            body: input.body,
            createdBy: admin.id,
            createdAt: now,
            updatedAt: now,
          })
          .returning(announcementColumns),
        db.insert(notificationReads).values({ userId: admin.id, notificationId: id, readAt: now }),
      ]);
      if (!created) throw new Error("お知らせの行が返りませんでした");
      const response = adminAnnouncementSchema.parse(created);
      // メンバー向けの Discord 通知。応答を返したあとに送り、失敗しても作成は取り消さない
      runAfterResponse(
        c,
        notifyAnnouncementPublished(c.env.DISCORD_MEMBER_WEBHOOK_URL, {
          id: response.id,
          title: response.title,
          origin: new URL(c.req.url).origin,
        }),
      );
      return c.json(response, 201);
    } catch (error) {
      console.error("お知らせの作成に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // お知らせの編集（タイトルと本文の置き換え）。未読には戻さない
  .patch("/:id", jsonBodyLimit, jsonInput(announcementInputSchema), async (c) => {
    const input = c.req.valid("json");
    const db = drizzle(c.env.DB);
    try {
      const [updated] = await db
        .update(notifications)
        .set({ title: input.title, body: input.body, updatedAt: new Date().toISOString() })
        .where(isAnnouncement(c.req.param("id")))
        .returning(announcementColumns);
      if (!updated) return c.json({ ok: false, error: "not_found" }, 404);
      return c.json(adminAnnouncementSchema.parse(updated), 200);
    } catch (error) {
      console.error("お知らせの編集に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // お知らせの削除。行ごと消す（既読の行は外部キーの cascade で消える）
  .delete("/:id", async (c) => {
    const db = drizzle(c.env.DB);
    try {
      const deleted = await db
        .delete(notifications)
        .where(isAnnouncement(c.req.param("id")))
        .returning({ id: notifications.id });
      if (deleted.length === 0) return c.json({ ok: false, error: "not_found" }, 404);
      return c.body(null, 204);
    } catch (error) {
      console.error("お知らせの削除に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  });
