import type { D1Database } from "@cloudflare/workers-types";
import type { EncounterIgnoredReason } from "@app/shared";
import { displayName } from "../discord/notify";
import { jstDate } from "../points/week";

// デバイスからの「会った」の記録（POST /api/device/encounters の中身。docs/encounter-design.html の「API」）。
// 確認と書き込みを 1 文の INSERT … SELECT にまとめ、理由を調べる読み取りと同じ batch で流す。
// 運営の無効化や持ち主の付け替えと重なっても、どちらが先に流れたかで結果が決まり、
// 「認証のあとに無効にされたデバイスの記録」や「付け替えのあとの古い持ち主の出会い」は入らない。

export type RecordInput = {
  /** 鍵で確かめた、送ってきたデバイス */
  observerDeviceId: string;
  peerBeaconId: string;
  ageSec: number;
  rssi?: number;
  durationSec?: number;
  /** 受け取った時刻。1 リクエストで 1 回だけ取って渡す */
  now: Date;
};

export type RecordOutcome =
  | { kind: "recorded"; peerName: string }
  | { kind: "duplicate"; peerName: string }
  | { kind: "ignored"; reason: EncounterIgnoredReason }
  /** 送ってきたデバイスが、認証のあとに無効にされていた（403） */
  | { kind: "device_disabled" }
  /** 送ってきたデバイスの行が無い。行は消さないので起きないはずだが、起きたら認証の失敗として扱う（401） */
  | { kind: "unknown_device" };

/** 記録したあとの、2 台のデバイスと相手の持ち主の状態。返事の種類を決めるのに使う */
export type RecordState = {
  observer_status: string;
  observer_user_id: string | null;
  peer_id: string | null;
  peer_status: string | null;
  peer_user_id: string | null;
  peer_name: string | null;
  peer_github_username: string | null;
};

/**
 * 記録できなかったときの返事を、設計書の表の順で決める。どれにも当てはまらなければ duplicate（同じ日の同じ 2 人の行がもうある）。
 * 持ち主のいないデバイスには、相手の状態も名前も返さないよう、no_owner を相手の確認より先に見る
 */
export function outcomeOf(
  observerDeviceId: string,
  inserted: boolean,
  state: RecordState | undefined,
): RecordOutcome {
  if (!state) return { kind: "unknown_device" };
  const peerName = () => displayName(state.peer_name, state.peer_github_username ?? "");
  if (inserted) return { kind: "recorded", peerName: peerName() };
  if (state.observer_status !== "active") return { kind: "device_disabled" };
  if (state.observer_user_id === null) return { kind: "ignored", reason: "no_owner" };
  if (state.peer_id === observerDeviceId) return { kind: "ignored", reason: "self" };
  if (state.peer_id === null) return { kind: "ignored", reason: "unknown_peer" };
  if (state.peer_status !== "active") return { kind: "ignored", reason: "peer_disabled" };
  if (state.peer_user_id === null) return { kind: "ignored", reason: "peer_no_owner" };
  return { kind: "duplicate", peerName: peerName() };
}

export async function recordEncounter(db: D1Database, input: RecordInput): Promise<RecordOutcome> {
  const receivedAt = input.now.toISOString();
  const metAtDate = new Date(input.now.getTime() - input.ageSec * 1000);
  const metAt = metAtDate.toISOString();

  const [insert, read] = await db.batch([
    // 2 台とも有効で持ち主がいて、別のデバイスのときだけ 1 行入れる。2 人は ID の順（CHECK encounters_user_order と同じ比較）。
    // 同じ日の同じ 2 人の行（取り消していないもの）がもうあれば、部分一意索引に当たって何も入らない。
    // 持ち主の比較（p.user_id != o.user_id）は、1 人 1 台の索引があるので本来は不要だが、CHECK で batch ごと失敗しないよう入れておく。
    // SELECT に JOIN があるときは、ON CONFLICT の ON と見分けるため WHERE が要る（SQLite の決まり）
    db
      .prepare(
        `INSERT INTO encounters
           (id, user_low_id, user_high_id, met_on, met_at, received_at, observer_device_id, peer_device_id, rssi, duration_sec)
         SELECT ?1, min(o.user_id, p.user_id), max(o.user_id, p.user_id), ?2, ?3, ?4, o.id, p.id, ?5, ?6
         FROM devices AS o
         JOIN devices AS p ON p.beacon_id = ?7
         WHERE o.id = ?8
           AND o.status = 'active' AND o.user_id IS NOT NULL
           AND p.status = 'active' AND p.user_id IS NOT NULL
           AND p.id != o.id AND p.user_id != o.user_id
         ON CONFLICT DO NOTHING
         RETURNING id`,
      )
      .bind(
        crypto.randomUUID(),
        jstDate(metAtDate),
        metAt,
        receivedAt,
        input.rssi ?? null,
        input.durationSec ?? null,
        input.peerBeaconId,
        input.observerDeviceId,
      ),
    // 書き込みの直後の状態を読む。返事の種類（と相手の名前）を決めるのに使う
    db
      .prepare(
        `SELECT o.status AS observer_status, o.user_id AS observer_user_id,
                p.id AS peer_id, p.status AS peer_status, p.user_id AS peer_user_id,
                u.name AS peer_name, u.github_username AS peer_github_username
         FROM devices AS o
         LEFT JOIN devices AS p ON p.beacon_id = ?1
         LEFT JOIN users AS u ON u.id = p.user_id
         WHERE o.id = ?2`,
      )
      .bind(input.peerBeaconId, input.observerDeviceId),
  ]);
  const inserted = (insert?.results.length ?? 0) > 0;
  const state = read?.results[0] as RecordState | undefined;
  return outcomeOf(input.observerDeviceId, inserted, state);
}
