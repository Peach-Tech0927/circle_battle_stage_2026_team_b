import { LIST_LIMIT } from "@app/shared";

// ページ分けをしない一覧（タスク一覧・承認待ち・参加者・ランキング）の件数の上限。
// SQL では LIST_READ_LIMIT 件（上限 + 1）まで読み、上限を超えた分を切り捨てたかどうかを truncated で返す。

/** SQL の LIMIT に渡す件数。切り捨てたかどうかを見分けるため、上限より 1 件多く読む */
export const LIST_READ_LIMIT = LIST_LIMIT + 1;

/** 上限 + 1 件まで読んだ行を、上限までに切る */
export function limitList<T>(rows: T[]): { items: T[]; truncated: boolean } {
  return { items: rows.slice(0, LIST_LIMIT), truncated: rows.length > LIST_LIMIT };
}
