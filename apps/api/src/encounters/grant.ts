import type { D1Database } from "@cloudflare/workers-types";
import { ENCOUNTER_POINTS } from "@app/shared";
import { type EncounterSelectRow, selectEncounter } from "./queries";

// 出会いのポイントの付与と、出会いの取り消し（docs/encounter-design.html の「付与の中身」「取り消しの中身」）。
// どちらも対象を先に読んでから 1 件ずつ書くのではなく、条件付きの文で直接書き、1 回の batch（1 つのトランザクション）で流す。
// 付与と取り消しがどちらの順で流れても、「ポイントが付いたのに戻されていない取り消し済みの出会い」は残らない
// （取り消しが先なら付与は素通りし、付与が先なら取り消しがマイナスの行を足す）。
// 付与はいまは運営のボタンから呼ぶ。毎日の自動の付与（Workers の Cron）にするときも、grantAll を呼ぶだけで済む。

/** 台帳の行の ID。SQL の中で乱数から作る（1 文で何行も入れるので、JS から 1 つずつ渡せない）。英数字だけなのでカーソルにも使える */
const RANDOM_ID = "lower(hex(randomblob(16)))";

/**
 * 付与した時点の相手の表示名。表示名が無ければ GitHub のユーザー名。
 * 名前はログインのときに sanitizeProfileName で整えて保存しているので、ここでは空と空白だけを見る
 */
const peerName = (alias: string) =>
  `coalesce(nullif(trim(${alias}.name), ''), ${alias}.github_username)`;

/**
 * 未付与で取り消していない出会いの、片方の人の分を台帳に入れる INSERT … SELECT。
 * 条件は部分索引 encounters_pending_idx の WHERE と同じ書き方にする（値をバインドしない）。
 * 台帳への挿入には ON CONFLICT を付けない。dedupe_key の一意の索引に当たったら batch 全体を失敗させる
 * （「granted_at が空なのに台帳に行がある」は正しく動いているかぎり起きない。食い違いを黙って通すより、気づけるほうを選ぶ）
 */
export const insertGrantSql = (side: "low" | "high") => {
  const [self, peer] =
    side === "low" ? ["e.user_low_id", "e.user_high_id"] : ["e.user_high_id", "e.user_low_id"];
  return `INSERT INTO point_entries
      (id, user_id, points, reason, progress_id, encounter_id, reverses_entry_id, task_title, dedupe_key, created_by, created_at)
    SELECT ${RANDOM_ID}, ${self}, ?1, 'encounter', NULL, e.id, NULL,
           ${peerName("peer")} || ' さんと会った',
           'encounter:' || e.id || ':' || ${self}, ?2, ?3
    FROM encounters AS e
    JOIN users AS peer ON peer.id = ${peer}
    WHERE e.granted_at IS NULL AND e.cancelled_at IS NULL`;
};

/** 付与した出会いに印を付ける。条件は insertGrantSql と同じで、部分索引 encounters_pending_idx を使う */
export const MARK_GRANTED_SQL = `UPDATE encounters SET granted_at = ?1, granted_by = ?2
  WHERE granted_at IS NULL AND cancelled_at IS NULL
  RETURNING id`;

/**
 * 未付与で取り消していない出会いの全部に、2 人に ENCOUNTER_POINTS ずつ付ける。付けた出会いの件数を返す（0 件もある）。
 * 1・2 で 2 人の分を台帳に入れ、3 で同じ条件の出会いに granted_at を入れる。3 つとも同じ時刻（ボタンを押した時刻）を入れる。
 * 二重の付与を止めるのは 3 の「granted_at が空の行だけ」という条件で、3 文は必ず一緒に成功するか一緒に失敗する。
 * 相手が無効化されたメンバーでも、2 人とも付ける
 */
export async function grantAll(
  db: D1Database,
  { adminId, now }: { adminId: string; now: string },
): Promise<number> {
  const [, , marked] = await db.batch([
    db.prepare(insertGrantSql("low")).bind(ENCOUNTER_POINTS, adminId, now),
    db.prepare(insertGrantSql("high")).bind(ENCOUNTER_POINTS, adminId, now),
    db.prepare(MARK_GRANTED_SQL).bind(now, adminId),
  ]);
  return marked?.results.length ?? 0;
}

export type CancelOutcome =
  | { kind: "cancelled"; encounter: EncounterSelectRow }
  | { kind: "not_found" }
  | { kind: "already_cancelled" };

/**
 * 出会いを 1 件取り消す。付与済みなら、その出会いの付与の行（理由が encounter）のうち、まだ取り消していないものそれぞれに、
 * 符号を反転した reversal の行を足す（未付与なら 0 行）。user_id・encounter_id・task_title は元の行から写す
 * （CHECK では「取り消す付与と同じ側」を確かめられないため。タスクの取り消しと同じやり方）。
 * どちらの文も「出会いがまだ取り消されていないときだけ」。同じ付与を 2 回取り消すことは、この条件と
 * reverses_entry_id の一意の索引で止める
 */
export async function cancelEncounter(
  db: D1Database,
  { encounterId, adminId, now }: { encounterId: string; adminId: string; now: string },
): Promise<CancelOutcome> {
  const [, cancelled, read] = await db.batch([
    db
      .prepare(
        `INSERT INTO point_entries
           (id, user_id, points, reason, progress_id, encounter_id, reverses_entry_id, task_title, dedupe_key, created_by, created_at)
         SELECT ${RANDOM_ID}, g.user_id, -g.points, 'reversal', g.progress_id, g.encounter_id, g.id, g.task_title,
                'reverse:' || g.id, ?2, ?3
         FROM point_entries AS g
         JOIN encounters AS e ON e.id = g.encounter_id
         WHERE g.encounter_id = ?1 AND g.reason = 'encounter' AND e.cancelled_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM point_entries AS r WHERE r.reverses_entry_id = g.id)`,
      )
      .bind(encounterId, adminId, now),
    db
      .prepare(
        `UPDATE encounters SET cancelled_at = ?2, cancelled_by = ?3
         WHERE id = ?1 AND cancelled_at IS NULL
         RETURNING id`,
      )
      .bind(encounterId, now, adminId),
    // 取り消したあとの出会い。応答と、0 件だったときの理由に使う
    selectEncounter(db, encounterId),
  ]);
  const encounter = read?.results[0] as EncounterSelectRow | undefined;
  if (!encounter) return { kind: "not_found" };
  if ((cancelled?.results.length ?? 0) === 0) return { kind: "already_cancelled" };
  return { kind: "cancelled", encounter };
}
