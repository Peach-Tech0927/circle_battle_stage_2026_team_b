import {
  type AdminMember,
  type AdminMemberError,
  adminMemberActionResponseSchema,
  adminMembersResponseSchema,
} from "@app/shared";
import { and, asc, eq, exists, inArray, isNotNull, isNull, ne } from "drizzle-orm";
import { type DrizzleD1Database, drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { Hono } from "hono";
import { adminIds } from "../auth/routes";
import { progress, sessions, submissionImages, submissions, users } from "../db/schema";
import type { AppEnv } from "../env";
import { adminGrantedNotification } from "../notifications/statements";
import { deleteImageObjectsAfterResponse } from "../tasks/submission-images";
import { grantableMember, operatorIsActiveAdmin } from "./member-conditions";

// 運営のメンバーの管理（/api/admin/members）。誰でも GitHub でログインしてメンバーになれるので、
// 運営が「無効」にして外せるようにする。無効な人はログインできず、持っているセッションも使えない（auth/session.ts の loadUser）。
// メンバーを運営にする・運営から外す操作もここに置く。
// どの操作も、承認と同じく「いまの状態がこれなら変える」条件付きの 1 文で書き、0 件なら理由を同じ batch の読み取りで調べる。
// 「操作した人が、いまも運営で、無効でない」も条件に入れる（operatorIsActiveAdmin）。外れていたら、ほかの理由より先に 403 を返す。
//
// サーバーの設定（ADMIN_GITHUB_IDS）で運営に決まっている人は、無効にも、運営から外すこともできない。
// この判定は書き込みの条件に入れず、先に github_id を読んで決める。D1 は 1 文に渡せる値の数に上限があり、設定の人数で文が変わるのを避けるため。
// github_id は行を作ったあと変わらず、環境変数もリクエストの途中で変わらないので、先に読んでもほかの操作と競って結果が変わることはない。

type Db = DrizzleD1Database;

/** 運営が見るメンバーの列。githubId は応答に出さず、設定の運営かどうかを決めるのに使う（toAdminMember） */
const memberColumns = {
  id: users.id,
  githubId: users.githubId,
  githubUsername: users.githubUsername,
  name: users.name,
  avatarUrl: users.avatarUrl,
  isAdmin: users.isAdmin,
  disabledAt: users.disabledAt,
};

type MemberRow = Omit<AdminMember, "isConfiguredAdmin"> & { githubId: number };

/** サーバーの設定（ADMIN_GITHUB_IDS）で運営に決まっている人か */
const isConfiguredAdmin = (env: AppEnv["Bindings"], githubId: number) =>
  adminIds(env.ADMIN_GITHUB_IDS).has(githubId);

/** DB の行を応答の形にする。githubId は外し、設定の運営かどうかに変える */
function toAdminMember(env: AppEnv["Bindings"], { githubId, ...member }: MemberRow): AdminMember {
  return { ...member, isConfiguredAdmin: isConfiguredAdmin(env, githubId) };
}

/**
 * 「その人が無効になっていて、操作した運営本人ではなく、操作した人がいまも運営」。
 * 無効化の後始末（セッションの削除・参加を外す）をこの条件付きにして、無効化が断られたとき（自分自身・存在しない・権限がなくなった）に
 * 何も消さないようにする。すでに無効だった人にもう一度流しても、残っていないものを消すだけなので害はない
 */
const isDisabledTarget = (db: Db, userId: string, adminId: string) =>
  exists(
    db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.id, userId),
          ne(users.id, adminId),
          isNotNull(users.disabledAt),
          operatorIsActiveAdmin(db, adminId),
        ),
      ),
  );

/**
 * 断る理由を見分けるための、操作した人と相手の状態。書き込みの前（設定の運営か）と、0 件だったあとの両方で使う。
 * 操作した人がいまも運営（で、無効でない）なら 1 行返り、相手がいなければ target が null。行がなければ、操作した人はもう運営でない。
 * batch の結果は列名で値を取り出すので、同じ名前の列が並ばないよう、相手の列だけを選ぶ
 */
function selectTarget(db: Db, userId: string, adminId: string) {
  const target = alias(users, "target");
  return db
    .select({
      target: {
        id: target.id,
        githubId: target.githubId,
        isAdmin: target.isAdmin,
      },
    })
    .from(users)
    .leftJoin(target, eq(target.id, userId))
    .where(and(eq(users.id, adminId), eq(users.isAdmin, true), isNull(users.disabledAt)))
    .limit(1);
}
type TargetRow = Awaited<ReturnType<typeof selectTarget>>[number];
type Target = NonNullable<TargetRow["target"]>;

type Failure = {
  status: 400 | 403 | 404 | 409;
  error: AdminMemberError | "forbidden" | "not_found";
};

/**
 * どの操作にも共通の断り方。操作した人がもう運営でなければ 403、相手がいなければ 404。
 * どちらでもなければ、操作ごとの理由（reasonOf）で決める
 */
function refusalOf<T extends Failure | null>(
  row: TargetRow | undefined,
  reasonOf: (target: Target) => T,
): Failure | T {
  if (!row) return { status: 403, error: "forbidden" };
  if (!row.target) return { status: 404, error: "not_found" };
  return reasonOf(row.target);
}

export const adminMemberRoutes = new Hono<AppEnv>()

  // メンバーの一覧。無効な人も含めて全員を、最初にログインした順に返す
  .get("/", async (c) => {
    const rows = await drizzle(c.env.DB)
      .select(memberColumns)
      .from(users)
      .orderBy(asc(users.createdAt), asc(users.id));
    const items = rows.map((row) => toAdminMember(c.env, row));
    return c.json(adminMembersResponseSchema.parse({ items }), 200);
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
      const [current] = await selectTarget(db, userId, admin.id);
      const refused = refusalOf(current, (target) => {
        if (target.id === admin.id) return { status: 400, error: "cannot_disable_self" };
        if (isConfiguredAdmin(c.env, target.githubId)) {
          return { status: 400, error: "cannot_disable_configured_admin" };
        }
        return null;
      });
      if (refused) return c.json({ ok: false, error: refused.error }, refused.status);

      // batch は 1 つのトランザクションで順に流れるので、途中にほかの書き込みは入らない
      const [disabled, , removedImages, , , [state]] = await db.batch([
        // 自分自身とすでに無効な人は、条件で断る
        db
          .update(users)
          .set({ disabledAt: now, updatedAt: now })
          .where(
            and(
              eq(users.id, userId),
              ne(users.id, admin.id),
              isNull(users.disabledAt),
              operatorIsActiveAdmin(db, admin.id),
            ),
          )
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
        selectTarget(db, userId, admin.id),
      ]);
      const [member] = disabled;
      if (member) {
        deleteImageObjectsAfterResponse(c, removedImages);
        return c.json(
          adminMemberActionResponseSchema.parse({ ok: true, member: toAdminMember(c.env, member) }),
          200,
        );
      }
      const failure = refusalOf(state, () => ({ status: 409, error: "already_disabled" }));
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      console.error("メンバーの無効化に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 解除。無効にした日時を消す。外した参加は戻さない（もう一度参加してもらう）
  .post("/:userId/enable", async (c) => {
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    const userId = c.req.param("userId");
    const db = drizzle(c.env.DB);

    try {
      const [enabled, [state]] = await db.batch([
        db
          .update(users)
          .set({ disabledAt: null, updatedAt: new Date().toISOString() })
          .where(
            and(
              eq(users.id, userId),
              isNotNull(users.disabledAt),
              operatorIsActiveAdmin(db, admin.id),
            ),
          )
          .returning(memberColumns),
        selectTarget(db, userId, admin.id),
      ]);
      const [member] = enabled;
      if (member) {
        return c.json(
          adminMemberActionResponseSchema.parse({ ok: true, member: toAdminMember(c.env, member) }),
          200,
        );
      }
      const failure = refusalOf(state, () => ({ status: 409, error: "not_disabled" }));
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      console.error("メンバーの無効化の解除に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 運営にする。同じ batch で、本人あての通知（admin_granted）を 1 件作る。
  // 設定の運営でまだ運営になっていない人（設定に足したあと、ログインし直していない人）も、ふつうに運営にできる
  .post("/:userId/grant-admin", async (c) => {
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    const userId = c.req.param("userId");
    const now = new Date().toISOString();
    const db = drizzle(c.env.DB);

    try {
      const [, granted, [state]] = await db.batch([
        // UPDATE と同じ条件で、UPDATE より前に置く（理由は adminGrantedNotification）
        adminGrantedNotification(db, {
          notificationId: crypto.randomUUID(),
          userId,
          adminId: admin.id,
          now,
        }),
        db
          .update(users)
          .set({ isAdmin: true, updatedAt: now })
          .where(grantableMember(db, userId, admin.id))
          .returning(memberColumns),
        selectTarget(db, userId, admin.id),
      ]);
      const [member] = granted;
      if (member) {
        return c.json(
          adminMemberActionResponseSchema.parse({ ok: true, member: toAdminMember(c.env, member) }),
          200,
        );
      }
      const failure = refusalOf(state, (target) => ({
        status: 409,
        error: target.isAdmin ? "already_admin" : "member_disabled",
      }));
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      console.error("メンバーを運営にする操作に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 運営から外す。相手が無効でも外せる。通知は作らない。
  // セッションは消さない。運営かどうかは毎回 DB の値で判定する（requireAdmin）ので、外したあとのリクエストから 403 になる
  .post("/:userId/revoke-admin", async (c) => {
    const admin = c.var.user;
    if (!admin) return c.json({ ok: false, error: "unauthorized" }, 401);
    const userId = c.req.param("userId");
    const db = drizzle(c.env.DB);

    try {
      const [current] = await selectTarget(db, userId, admin.id);
      const refused = refusalOf(current, (target) => {
        // 操作した人が必ず残るので、運営が 0 人にならない
        if (target.id === admin.id) return { status: 400, error: "cannot_revoke_self" };
        if (isConfiguredAdmin(c.env, target.githubId)) {
          return { status: 400, error: "cannot_revoke_configured_admin" };
        }
        return null;
      });
      if (refused) return c.json({ ok: false, error: refused.error }, refused.status);

      const [revoked, [state]] = await db.batch([
        db
          .update(users)
          .set({ isAdmin: false, updatedAt: new Date().toISOString() })
          .where(
            and(
              eq(users.id, userId),
              ne(users.id, admin.id),
              eq(users.isAdmin, true),
              operatorIsActiveAdmin(db, admin.id),
            ),
          )
          .returning(memberColumns),
        selectTarget(db, userId, admin.id),
      ]);
      const [member] = revoked;
      if (member) {
        // 専用の操作の記録は持たないので、あとからたどれるようログに残す。名前は出さず、ID だけにする
        console.log(`運営 ${admin.id} が ${member.id} を運営から外しました`);
        return c.json(
          adminMemberActionResponseSchema.parse({ ok: true, member: toAdminMember(c.env, member) }),
          200,
        );
      }
      const failure = refusalOf(state, () => ({ status: 409, error: "not_admin" }));
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      console.error("メンバーを運営から外す操作に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  });
