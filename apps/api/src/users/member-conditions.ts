import { and, eq, exists, isNull } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { users } from "../db/schema";

// 運営がメンバーを操作する書き込み（無効化・解除・運営にする・外す）の WHERE に入れる条件。
// 同じ条件を、メンバーのルート（admin-member-routes.ts）と通知の INSERT（notifications/statements.ts）で使う。

type Db = DrizzleD1Database;

/**
 * 「操作した人が、いまも運営で、無効でない」。
 * requireAdmin はリクエストの初めに 1 回見るだけなので、そのあとにほかの運営がその人を運営から外す（無効にする）ことがある。
 * 書き込みの条件にも入れて、外された人の操作が通らないようにする。2 人の運営がほぼ同時にお互いを外しても、
 * 先の 1 つだけが通り、運営が 0 人にならない。
 * 操作する相手の行も users なので、操作した人の行は別名で引く
 */
export function operatorIsActiveAdmin(db: Db, adminId: string) {
  const operator = alias(users, "operator");
  return exists(
    db
      .select({ id: operator.id })
      .from(operator)
      .where(
        and(eq(operator.id, adminId), eq(operator.isAdmin, true), isNull(operator.disabledAt)),
      ),
  );
}

/** 運営にできる人（運営でなく、無効でない）の条件。運営にする UPDATE と通知の INSERT で同じものを使う */
export const grantableMember = (db: Db, userId: string, adminId: string) =>
  and(
    eq(users.id, userId),
    eq(users.isAdmin, false),
    isNull(users.disabledAt),
    operatorIsActiveAdmin(db, adminId),
  );
