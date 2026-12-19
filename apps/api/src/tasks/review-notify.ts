import type { D1Database } from "@cloudflare/workers-types";

// 判定の依頼の運営向け Discord 通知の間引き（#44）。同じ人・同じタスクについて、REVIEW_NOTIFY_INTERVAL_MS に 1 回まで送る。
// 判定の依頼と取り下げを繰り返して、運営のチャンネルに通知が大量に届かないようにする。
// メンバー向けの通知（承認されたとき）は間引かない。

/** 同じ人・同じタスクの判定の依頼の通知を、もう一度送れるようになるまでの長さ（10 分） */
export const REVIEW_NOTIFY_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 通知を送る権利を取る。取れたら true（そのときだけ送る）。
 * 「同じ人・同じタスクのどの progress 行にも、間隔の中の submit_notified_at が無い」ことを条件に、
 * いま判定を依頼した行の submit_notified_at だけを now にする。条件付きの 1 文なので、同時に来ても取れるのは 1 つだけ。
 * 辞退して参加し直すと別の行になるが、条件は同じ人・同じタスクの全部の行で見るので、すり抜けられない。
 * updated_at は変えない（判定を依頼した日時として、運営の一覧に出ているため）。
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
       WHERE id = ?2 AND task_id = ?3 AND user_id = ?4
         AND NOT EXISTS (
           SELECT 1 FROM progress p
           WHERE p.task_id = ?3 AND p.user_id = ?4 AND p.submit_notified_at > ?5)
       RETURNING id`,
    )
    .bind(now.toISOString(), target.progressId, target.taskId, target.userId, since)
    .first();
  return row !== null;
}
