import {
  announcementDetailSchema,
  notificationListResponseSchema,
  notificationPageQuerySchema,
  unreadCountResponseSchema,
} from "@app/shared";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import type { AppEnv } from "../env";
import { validQuery } from "../points/validate";
import {
  countUnread,
  markAllRead,
  markRead,
  selectAnnouncement,
  selectNotificationPage,
} from "./queries";

/**
 * メンバー向けの通知の API（/api/notifications、#61）。運営もメンバーとして使う。
 * /unread-count と /read-all は /:id より先に登録する（/:id に吸い込まれないように）
 */
export const notificationRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // 自分に見える通知を新しい順に NOTIFICATION_PAGE_SIZE 件。続きは nextCursor を cursor に渡す
  .get("/", validQuery(notificationPageQuerySchema, "invalid_cursor"), async (c) => {
    // requireUser を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const { cursor } = c.req.valid("query");
    const page = await selectNotificationPage(
      c.env.DB,
      user.id,
      cursor === undefined ? undefined : Number(cursor),
    );
    return c.json(notificationListResponseSchema.parse(page), 200);
  })

  // 未読の件数（UNREAD_COUNT_CAP で切る）
  .get("/unread-count", async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const count = await countUnread(c.env.DB, user.id);
    return c.json(unreadCountResponseSchema.parse({ count }), 200);
  })

  // すべて既読にする。本文は受け取らない
  .post("/read-all", async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    await markAllRead(c.env.DB, user.id);
    return c.json({ ok: true as const }, 200);
  })

  // 手で書いたお知らせ 1 件。GET では既読にしない（画面が読み込めたあとに POST …/read を呼ぶ）
  .get("/:id", async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const detail = await selectAnnouncement(c.env.DB, user.id, c.req.param("id"));
    // ない・ほかの人あて・自動の通知は、どれも同じ 404
    if (!detail) return c.json({ ok: false, error: "not_found" }, 404);
    return c.json(announcementDetailSchema.parse(detail), 200);
  })

  // 1 件を既読にする（種類は問わない）。すでに既読なら何もせず 200。見えない・ない ID は 404
  .post("/:id/read", async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false, error: "unauthorized" }, 401);
    const found = await markRead(c.env.DB, user.id, c.req.param("id"), new Date().toISOString());
    if (!found) return c.json({ ok: false, error: "not_found" }, 404);
    return c.json({ ok: true as const }, 200);
  });
