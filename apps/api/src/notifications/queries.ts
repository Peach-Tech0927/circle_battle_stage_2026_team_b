import {
  type AnnouncementDetail,
  NOTIFICATION_PAGE_SIZE,
  type NotificationItem,
  type NotificationKind,
  UNREAD_COUNT_CAP,
} from "@app/shared";
import type { D1Database } from "@cloudflare/workers-types";

// 通知（#61）を読む SQL と、既読にする SQL。
// 未読の決まりは UNREAD の 1 か所にだけ書き、件数と一覧・詳細の read の両方で使う。
// 全員向け（recipient_id is null）と本人あて（recipient_id = 本人）は別の SELECT にする。
// 1 文の OR にすると、SQLite は両方を集めてから並べ替える計画になり、通知が溜まるほど読む量が増えるため。
// どちらも notifications_recipient_seq_idx（recipient_id, seq）の範囲読みで済む。
// 日時の比較はどこにも使わない（並び・続き・既読の境界はすべて seq）。

/**
 * 利用者 ?1 にとって、通知 n が未読である条件（見えるかどうかは、呼ぶ側の SELECT の WHERE で絞る）。
 * - 境界（users.notifications_read_seq）より後に書き込まれた
 * - その人の既読の行がない
 * 境界は c.var.user ではなく、この問い合わせの中で users から引く
 * （同じ利用者の別のリクエストで「すべて既読」が終わった直後でも、古い値を使わないため）
 */
const UNREAD = `(n.seq > (SELECT u.notifications_read_seq FROM users u WHERE u.id = ?1)
  AND NOT EXISTS (SELECT 1 FROM notification_reads r WHERE r.user_id = ?1 AND r.notification_id = n.id))`;

/** 全員向けと本人あての、それぞれの見える条件。?1 は利用者の ID */
const AUDIENCES = ["n.recipient_id IS NULL", "n.recipient_id = ?1"] as const;

/** 1 回に読む行の数。1 件多く読んで、続きがあるかを決める */
const PAGE_READ = NOTIFICATION_PAGE_SIZE + 1;

/** D1 が返す一覧の 1 行（列名は DB のまま） */
type ListDbRow = {
  seq: number;
  id: string;
  kind: NotificationKind;
  title: string;
  points: number | null;
  task_id: string | null;
  created_at: string;
  /** NOT (UNREAD) の結果。SQLite は真偽を 0 / 1 で返す */
  is_read: number;
};

/** batch の n 文目が返した行。型の上ではないこともあるので、ここでならす */
function rowsOf<T>(results: readonly { results: unknown[] }[], n: number): T[] {
  return (results[n]?.results ?? []) as T[];
}

/**
 * 通知の一覧の 1 ページ。全員向けと本人あてを、それぞれ seq の新しい順に PAGE_READ 件ずつ 1 つの batch で読み、
 * ここで seq の大きい順に混ぜて切る。2 つの上位 PAGE_READ 件ずつを合わせれば、全体の上位 PAGE_READ 件は必ず含まれる。
 * cursor は前のページで返した最後の行の seq。その行より古い（seq が小さい）ものから読む
 */
export async function selectNotificationPage(
  db: D1Database,
  userId: string,
  cursor: number | undefined,
): Promise<{ items: NotificationItem[]; nextCursor: string | null }> {
  // カーソルがなければ、どの seq よりも大きい値で区切る（SQL を 1 つの形にするため）
  const before = cursor ?? Number.MAX_SAFE_INTEGER;
  const statements = AUDIENCES.map((audience) =>
    db
      .prepare(
        `SELECT n.seq, n.id, n.kind, n.title, n.points, n.task_id, n.created_at, NOT ${UNREAD} AS is_read
         FROM notifications n
         WHERE ${audience} AND n.seq < ?2
         ORDER BY n.seq DESC
         LIMIT ?3`,
      )
      .bind(userId, before, PAGE_READ),
  );
  const results = await db.batch(statements);
  const merged = [...rowsOf<ListDbRow>(results, 0), ...rowsOf<ListDbRow>(results, 1)]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, PAGE_READ);
  const page = merged.slice(0, NOTIFICATION_PAGE_SIZE);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      id: row.id,
      kind: row.kind,
      title: row.title,
      points: row.points,
      taskId: row.task_id,
      createdAt: row.created_at,
      read: row.is_read === 1,
    })),
    // 続きのカーソルは、利用者に返した最後の行（DB から読んだ PAGE_READ 件目ではない）の seq
    nextCursor: merged.length > NOTIFICATION_PAGE_SIZE && last ? String(last.seq) : null,
  };
}

/**
 * 未読の件数。全員向けと本人あてを別々に、それぞれ UNREAD_COUNT_CAP 件まで数えて足し、上限で切る。
 * 上限は「数える件数」の上限で、「調べる件数」の上限ではない（境界より後の通知は、既読の行を 1 件ずつ引いて調べる）
 */
export async function countUnread(db: D1Database, userId: string): Promise<number> {
  const statements = AUDIENCES.map((audience) =>
    db
      .prepare(
        `SELECT count(*) AS count FROM (
           SELECT 1 FROM notifications n WHERE ${audience} AND ${UNREAD} LIMIT ?2
         )`,
      )
      .bind(userId, UNREAD_COUNT_CAP),
  );
  const results = await db.batch(statements);
  const total = [0, 1]
    .map((n) => rowsOf<{ count: number }>(results, n)[0]?.count ?? 0)
    .reduce((sum, count) => sum + count, 0);
  return Math.min(total, UNREAD_COUNT_CAP);
}

/**
 * 手で書いたお知らせ 1 件（kind = announcement だけ）。見えない・ない・自動の通知の ID は、どれも undefined
 * （ある・ないを見分けられないようにする）
 */
export async function selectAnnouncement(
  db: D1Database,
  userId: string,
  id: string,
): Promise<AnnouncementDetail | undefined> {
  const row = await db
    .prepare(
      `SELECT n.id, n.title, n.body, n.created_at, n.updated_at, NOT ${UNREAD} AS is_read
       FROM notifications n
       WHERE n.id = ?2 AND n.kind = 'announcement' AND (n.recipient_id IS NULL OR n.recipient_id = ?1)`,
    )
    .bind(userId, id)
    .first<{
      id: string;
      title: string;
      body: string;
      created_at: string;
      updated_at: string;
      is_read: number;
    }>();
  if (!row) return undefined;
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    read: row.is_read === 1,
  };
}

/**
 * 通知 1 件を既読にする。見える通知（全員向けか本人あて）なら、種類を問わず既読の行を入れる。
 * すでに既読なら何もしない（insert or ignore）。見える行があったかを同じ batch で読み、false なら 404 にする
 */
export async function markRead(
  db: D1Database,
  userId: string,
  id: string,
  now: string,
): Promise<boolean> {
  const visible = "n.id = ?2 AND (n.recipient_id IS NULL OR n.recipient_id = ?1)";
  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO notification_reads (user_id, notification_id, read_at)
         SELECT ?1, n.id, ?3 FROM notifications n WHERE ${visible}`,
      )
      .bind(userId, id, now),
    db.prepare(`SELECT 1 AS found FROM notifications n WHERE ${visible}`).bind(userId, id),
  ]);
  return rowsOf(results, 1).length > 0;
}

/**
 * すべて既読にする。境界をその時点の最大の seq まで進める（戻さない）。
 * 境界を DB の中で取るので、この UPDATE より前に書き込まれた通知だけが既読になり、あとから書き込まれた通知は必ず未読で残る。
 * updated_at はプロフィールの更新ではないので触らない
 */
export async function markAllRead(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(
      `UPDATE users
       SET notifications_read_seq = max(notifications_read_seq, (SELECT coalesce(max(seq), 0) FROM notifications))
       WHERE id = ?1`,
    )
    .bind(userId)
    .run();
}
