import {
  type AdminMemberError,
  adminMemberActionResponseSchema,
  adminMembersResponseSchema,
} from "@app/shared";
import { and, asc, eq, exists, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { type DrizzleD1Database, drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { progress, sessions, submissionImages, submissions, users } from "../db/schema";
import type { AppEnv } from "../env";
import { deleteImageObjectsAfterResponse } from "../tasks/submission-images";

// 運営のメンバーの管理（/api/admin/members）。誰でも GitHub でログインしてメンバーになれるので、
// 運営が「無効」にして外せるようにする。無効な人はログインできず、持っているセッションも使えない（auth/session.ts の loadUser）。
// 無効化と解除は、承認と同じく「いまの状態がこれなら変える」条件付きの 1 文で書き、0 件なら理由を同じ batch の読み取りで調べる。

type Db = DrizzleD1Database;

/** 運営が見るメンバーの列。adminMemberSchema と同じ項目 */
const memberColumns = {
  id: users.id,
  githubUsername: users.githubUsername,
  name: users.name,
  avatarUrl: users.avatarUrl,
  isAdmin: users.isAdmin,
  disabledAt: users.disabledAt,
};

/**
 * 「その人が無効になっていて、操作した運営本人ではない」。
 * 無効化の後始末（セッションの削除・参加を外す）をこの条件付きにして、無効化が断られたとき（自分自身・存在しない）に
 * 何も消さないようにする。すでに無効だった人にもう一度流しても、残っていないものを消すだけなので害はない
 */
const isDisabledTarget = (db: Db, userId: string, adminId: string) =>
  exists(
    db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), ne(users.id, adminId), isNotNull(users.disabledAt))),
  );

/** 0 件だった無効化・解除の理由を見分けるための、操作後のその人の状態 */
const selectMemberState = (db: Db, userId: string) =>
  db.select(memberColumns).from(users).where(eq(users.id, userId)).limit(1);

type Failure = { status: 400 | 404 | 409; error: AdminMemberError | "not_found" };

export const adminMemberRoutes = new Hono<AppEnv>()

  // メンバーの一覧。無効な人も含めて全員を、最初にログインした順に返す
  .get("/", async (c) => {
    const rows = await drizzle(c.env.DB)
      .select(memberColumns)
      .from(users)
      .orderBy(asc(users.createdAt), asc(users.id));
    return c.json(adminMembersResponseSchema.parse({ items: rows }), 200);
  })

  // 無効化。同じ batch で、その人のセッションをすべて消し、参加中・承認待ちの参加を外す（理由は admin）。
  // 外す参加の提出物（#75）も、外す UPDATE の直前に同じ条件で消す。添付した画像の行は、提出物より前に同じ条件で消し、
  // 無効にできたら、消した行の分だけ応答のあとに R2 から消す。
  // 台帳（獲得したポイント）と、完了・外れた参加の記録（完了の提出物も）は残す
  .post("/:userId/disable", async (c) => {
    // requireAdmin を通っているので必ずログイン済み。型の上で null を外すために確かめる
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    const userId = c.req.param("userId");
    const now = new Date().toISOString();
    const db = drizzle(c.env.DB);

    try {
      // batch は 1 つのトランザクションで順に流れるので、途中にほかの書き込みは入らない
      const [disabled, , removedImages, , , [state]] = await db.batch([
        // 自分自身とすでに無効な人は、条件で断る
        db
          .update(users)
          .set({ disabledAt: now, updatedAt: now })
          .where(and(eq(users.id, userId), ne(users.id, admin.id), isNull(users.disabledAt)))
          .returning(memberColumns),
        db
          .delete(sessions)
          .where(and(eq(sessions.userId, userId), isDisabledTarget(db, userId, admin.id))),
        // isDisabledTarget は users の UPDATE のあとでだけ真になるので、画像・提出物の削除は users の UPDATE より後に置く
        db
          .delete(submissionImages)
          .where(
            inArray(
              submissionImages.progressId,
              db
                .select({ id: progress.id })
                .from(progress)
                .where(
                  and(
                    eq(progress.userId, userId),
                    inArray(progress.status, ["in_progress", "submitted"]),
                    isDisabledTarget(db, userId, admin.id),
                  ),
                ),
            ),
          )
          .returning({ id: submissionImages.id, progressId: submissionImages.progressId }),
        db.delete(submissions).where(
          inArray(
            submissions.progressId,
            db
              .select({ id: progress.id })
              .from(progress)
              .where(
                and(
                  eq(progress.userId, userId),
                  inArray(progress.status, ["in_progress", "submitted"]),
                  isDisabledTarget(db, userId, admin.id),
                ),
              ),
          ),
        ),
        db
          .update(progress)
          .set({ status: "released", releasedReason: "admin", updatedAt: now })
          .where(
            and(
              eq(progress.userId, userId),
              inArray(progress.status, ["in_progress", "submitted"]),
              isDisabledTarget(db, userId, admin.id),
            ),
          ),
        selectMemberState(db, userId),
      ]);
      const [member] = disabled;
      if (member) {
        deleteImageObjectsAfterResponse(c, removedImages);
        return c.json(adminMemberActionResponseSchema.parse({ ok: true, member }), 200);
      }
      const failure: Failure = !state
        ? { status: 404, error: "not_found" }
        : state.id === admin.id
          ? { status: 400, error: "cannot_disable_self" }
          : { status: 409, error: "already_disabled" };
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      console.error("メンバーの無効化に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 解除。無効にした日時を消す。外した参加は戻さない（もう一度参加してもらう）
  .post("/:userId/enable", async (c) => {
    const userId = c.req.param("userId");
    const db = drizzle(c.env.DB);

    try {
      const [enabled, [state]] = await db.batch([
        db
          .update(users)
          .set({ disabledAt: null, updatedAt: new Date().toISOString() })
          .where(and(eq(users.id, userId), isNotNull(users.disabledAt)))
          .returning(memberColumns),
        selectMemberState(db, userId),
      ]);
      const [member] = enabled;
      if (member) {
        return c.json(adminMemberActionResponseSchema.parse({ ok: true, member }), 200);
      }
      const failure: Failure = !state
        ? { status: 404, error: "not_found" }
        : { status: 409, error: "not_disabled" };
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      console.error("メンバーの無効化の解除に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  });
