import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import {
  ADMIN_ENCOUNTER_PAGE_SIZE,
  type AdminEncounter,
  ENCOUNTER_GRANTS_LIMIT,
  type EncounterGrant,
} from "@app/shared";
import { type Cursor, encodeCursor } from "../points/queries";

// 出会いを読む問い合わせ（運営の一覧と、メンバーのお祝い）。
// users を 2 回引くので、列名がぶつからないよう raw SQL で別名を付けて読む。

/** 運営の一覧で読む列。2 人は ID の順（先の人が low、後の人が high） */
const ENCOUNTER_COLUMNS = `
  e.id, e.met_at, e.met_on, e.granted_at, e.cancelled_at, e.rssi, e.duration_sec,
  lo.id AS low_id, lo.github_username AS low_github_username, lo.name AS low_name, lo.avatar_url AS low_avatar_url,
  hi.id AS high_id, hi.github_username AS high_github_username, hi.name AS high_name, hi.avatar_url AS high_avatar_url
FROM encounters AS e
JOIN users AS lo ON lo.id = e.user_low_id
JOIN users AS hi ON hi.id = e.user_high_id`;

export type EncounterSelectRow = {
  id: string;
  met_at: string;
  met_on: string;
  granted_at: string | null;
  cancelled_at: string | null;
  rssi: number | null;
  duration_sec: number | null;
  low_id: string;
  low_github_username: string;
  low_name: string | null;
  low_avatar_url: string | null;
  high_id: string;
  high_github_username: string;
  high_name: string | null;
  high_avatar_url: string | null;
};

/** 読んだ行を応答の形にする。状態は 2 つの日時から決まる（取り消しが付与より優先） */
export function toAdminEncounter(row: EncounterSelectRow): AdminEncounter {
  return {
    id: row.id,
    users: [
      {
        id: row.low_id,
        githubUsername: row.low_github_username,
        name: row.low_name,
        avatarUrl: row.low_avatar_url,
      },
      {
        id: row.high_id,
        githubUsername: row.high_github_username,
        name: row.high_name,
        avatarUrl: row.high_avatar_url,
      },
    ],
    metAt: row.met_at,
    metOn: row.met_on,
    status:
      row.cancelled_at !== null ? "cancelled" : row.granted_at !== null ? "granted" : "pending",
    grantedAt: row.granted_at,
    cancelledAt: row.cancelled_at,
    rssi: row.rssi,
    durationSec: row.duration_sec,
  };
}

/** 出会い 1 件を読む（取り消しの応答と、0 件だったときの理由に使う） */
export const selectEncounter = (db: D1Database, encounterId: string) =>
  db.prepare(`SELECT ${ENCOUNTER_COLUMNS} WHERE e.id = ?1`).bind(encounterId);

/**
 * 運営の一覧。新しい順（met_at、同じなら id）に 1 ページ分（続きの判定用に 1 件多く読む）。
 * 索引 encounters_met_at_id_idx を後ろから読む。カーソルは行値で比べる（points/queries.ts の afterCursor と同じ理由）。
 * 「カーソルが空なら条件なし」を SQL の OR で書くと索引の範囲で読めなくなるので、文を分けている
 */
export function selectEncounterPage(db: D1Database, cursor: Cursor | undefined) {
  const order = `ORDER BY e.met_at DESC, e.id DESC LIMIT ${ADMIN_ENCOUNTER_PAGE_SIZE + 1}`;
  return cursor
    ? db
        .prepare(`SELECT ${ENCOUNTER_COLUMNS} WHERE (e.met_at, e.id) < (?1, ?2) ${order}`)
        .bind(cursor.createdAt, cursor.id)
    : db.prepare(`SELECT ${ENCOUNTER_COLUMNS} ${order}`);
}

/**
 * 未付与で取り消していない出会いの数。条件は部分索引 encounters_pending_idx の WHERE と同じ書き方にする
 * （SQLite が部分索引を使えると判断できるように。値をバインドしない）
 */
export const PENDING_COUNT_SQL =
  "SELECT count(*) AS count FROM encounters WHERE granted_at IS NULL AND cancelled_at IS NULL";
export const selectPendingCount = (db: D1Database): D1PreparedStatement =>
  db.prepare(PENDING_COUNT_SQL);

// ---- お祝い（GET /api/me/encounter-grants） ----

const DAY_MS = 24 * 60 * 60 * 1000;

type GrantSelectRow = {
  id: string;
  points: number;
  created_at: string;
  peer_id: string;
  peer_github_username: string;
  peer_name: string | null;
  peer_avatar_url: string | null;
};

/**
 * 本人の、出会いの付与のうち after より後に付いて、取り消されていないもの。古い順（created_at、同じなら id）に
 * ENCOUNTER_GRANTS_LIMIT 件まで（続きの判定用に 1 件多く読む）。
 * after を省いたときは 24 時間前より後。どちらの場合も 7 日より前の付与は返さない（古いお祝いをさかのぼらせない・読む行を抑える）。
 * 位置は付与の日時と行の ID の組で表す。1 回のボタンで付いた行は日時が同じになるので、日時だけでは「どこまで見たか」を表せないため。
 * 本人の行だけを、既存の索引（user_id, created_at, id）で読む。相手は 台帳の行 → 出会い → 相手のユーザー の順に引く
 */
export async function selectEncounterGrants(
  db: D1Database,
  userId: string,
  after: Cursor | undefined,
  now: Date,
) {
  const since = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const base = `
    SELECT g.id, g.points, g.created_at,
           peer.id AS peer_id, peer.github_username AS peer_github_username,
           peer.name AS peer_name, peer.avatar_url AS peer_avatar_url
    FROM point_entries AS g
    JOIN encounters AS e ON e.id = g.encounter_id
    JOIN users AS peer ON peer.id = CASE WHEN e.user_low_id = g.user_id THEN e.user_high_id ELSE e.user_low_id END
    WHERE g.user_id = ?1 AND g.reason = 'encounter' AND g.created_at >= ?2
      AND NOT EXISTS (SELECT 1 FROM point_entries AS r WHERE r.reverses_entry_id = g.id)`;
  const order = `ORDER BY g.created_at, g.id LIMIT ${ENCOUNTER_GRANTS_LIMIT + 1}`;
  const statement = after
    ? db
        .prepare(`${base} AND (g.created_at, g.id) > (?3, ?4) ${order}`)
        .bind(userId, since, after.createdAt, after.id)
    : db
        .prepare(`${base} AND g.created_at > ?3 ${order}`)
        .bind(userId, since, new Date(now.getTime() - DAY_MS).toISOString());
  const { results } = await statement.all<GrantSelectRow>();
  const items: EncounterGrant[] = results.slice(0, ENCOUNTER_GRANTS_LIMIT).map((row) => ({
    id: row.id,
    peer: {
      id: row.peer_id,
      githubUsername: row.peer_github_username,
      name: row.peer_name,
      avatarUrl: row.peer_avatar_url,
    },
    points: row.points,
    createdAt: row.created_at,
    cursor: encodeCursor({ createdAt: row.created_at, id: row.id }),
  }));
  return { items, hasMore: results.length > ENCOUNTER_GRANTS_LIMIT };
}
