import type { D1Database } from "@cloudflare/workers-types";
import { type SQL, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { progress } from "../db/schema";

// 判定の依頼の運営向け Discord 通知の間引き（#44）。同じ人・同じタスクについて、REVIEW_NOTIFY_INTERVAL_MS に 1 回まで送る。
// 判定の依頼と取り下げを繰り返して、運営のチャンネルに通知が大量に届かないようにする。
// メンバー向けの通知（承認されたとき）は間引かない。
// 運営が差し戻した・非承認にした・承認を取り消したときは、間引きの記録を消す（resetReviewNotification）。

/** 同じ人・同じタスクの判定の依頼の通知を、もう一度送れるようになるまでの長さ（10 分） */
export const REVIEW_NOTIFY_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 通知を送る権利を取る。取れたら true（そのときだけ送る）。
 * 「同じ人・同じタスクのどの progress 行にも、間隔の中の submit_notified_at が無い」ことを条件に、
 * いま判定を依頼した行の submit_notified_at だけを now にする。条件付きの 1 文なので、同時に来ても取れるのは 1 つだけ。
 * 辞退して参加し直すと別の行になるが、条件は同じ人・同じタスクの全部の行で見るので、すり抜けられない。
 * updated_at は変えない（判定を依頼した日時として、運営の一覧に出ているため）。
 * 行がまだ判定待ち（submitted）のときだけ取る。この関数は応答のあとに走るので、その前に運営が非承認にして間引きの記録を消していたら、
 * 外れた行に記録を入れ直さない（入れ直すと、出し直しの通知がまた間引かれる）。
 * 時刻の意味は「送る権利を取った日時」。送信に失敗しても戻さない（失敗が続いても、間隔より短くは送らない）。
 * 日時はどれも toISOString() の形（UTC・ミリ秒付き）なので、文字列のまま大小を比べられる
 */
export async function claimReviewNotification(
  db: D1Database,
  target: { progressId: string; taskId: string; userId: string },
  now: Date,
): Promise<boolean> {
  const since = new Date(now.getTime() - REVIEW_NOTIFY_INTERVAL_MS).toISOString();
  const row = await db
    .prepare(
      `UPDATE progress SET submit_notified_at = ?1
       WHERE id = ?2 AND task_id = ?3 AND user_id = ?4 AND status = 'submitted'
         AND NOT EXISTS (
           SELECT 1 FROM progress p
           WHERE p.task_id = ?3 AND p.user_id = ?4 AND p.submit_notified_at > ?5)
       RETURNING id`,
    )
    .bind(now.toISOString(), target.progressId, target.taskId, target.userId, since)
    .first();
  return row !== null;
}

/**
 * 同じ人・同じタスクの全部の progress 行の submit_notified_at を NULL に戻す文。運営の差し戻し・非承認・承認の取り消しの batch に入れる。
 * 運営に戻されたあとの出し直しは、本人の取り下げ → 再依頼とは違って運営が知るべきなので、10 分以内でも通知させるため。
 * owner は、その操作で実際に変わった行の (task_id, user_id) を 1 行返すサブクエリ。何も変わっていなければ 0 行なので、どの行も更新しない。
 * updated_at は変えない（その操作がもともと変える行の updated_at は、操作の文のほうで変わる）。
 * 運営がメンバーを無効化して参加を外すときは戻さない（無効なあいだは依頼できないため）
 */
export function resetReviewNotification(db: DrizzleD1Database, owner: SQL) {
  return db
    .update(progress)
    .set({ submitNotifiedAt: null })
    .where(sql`(${progress.taskId}, ${progress.userId}) = (${owner})`);
}
