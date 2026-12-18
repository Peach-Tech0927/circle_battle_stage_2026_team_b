import type { ClosedReason } from "@app/shared";

/**
 * 新しく参加できない理由を、当てはまるものすべて返す。空なら募集中。
 * 手動の終了だけを tasks.status に保存し、締め切りと定員は、そのときの時刻と参加者数から毎回決める（#28）。
 *
 * @param participantCount 外れた人（released）を除く参加者の数。参加中・承認待ち・完了の合計
 * @param now ISO 8601, UTC（ミリ秒付き）。closesAt と同じ形なので、文字列のまま比べられる
 */
export function closedReasonsOf(
  task: { status: string; capacity: number | null; closesAt: string | null },
  participantCount: number,
  now: string,
): ClosedReason[] {
  const reasons: ClosedReason[] = [];
  if (task.status === "closed") reasons.push("manual");
  if (task.closesAt !== null && task.closesAt <= now) reasons.push("deadline_passed");
  if (task.capacity !== null && participantCount >= task.capacity) reasons.push("capacity_reached");
  return reasons;
}
