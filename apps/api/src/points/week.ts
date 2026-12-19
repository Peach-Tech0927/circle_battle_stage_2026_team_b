/** 日本時間と UTC の差。日本には夏時間がないので、いつでも 9 時間で計算できる */
const JST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_MS = 7 * DAY_MS;

/**
 * その時刻の、日本時間の日付（2026-12-19 の形）。9 時間を足した時刻の UTC の日付を読む。
 * 出会いの「会った日」（encounters.met_on）に使う
 */
export function jstDate(at: Date): string {
  return new Date(at.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * 週の境界。どれも UTC の ISO 8601（ミリ秒付き）の文字列で、
 * 台帳の created_at と同じ形なので文字列の大小で比べられる。
 * 週は「開始以上・次の週の開始未満」で数える。
 */
export type WeekRange = {
  /** 先週の開始（日本時間の月曜 0:00） */
  lastWeekStart: string;
  /** 今週の開始（日本時間の月曜 0:00） */
  weekStart: string;
  /** 来週の開始。今週はこの時刻の手前まで */
  nextWeekStart: string;
};

/**
 * now を含む週（日本時間の月曜 0:00 始まり）の境界を返す。
 * 「いま」を引数で受け取るのは、テストで日時を固定して境界を確かめるため。
 */
export function weekRange(now: Date): WeekRange {
  // 日本時間の日付と曜日を、UTC の関数で読めるよう 9 時間ずらす
  const jst = new Date(now.getTime() + JST_OFFSET_MS);
  // getUTCDay は日曜が 0。月曜からの経過日数にする
  const daysSinceMonday = (jst.getUTCDay() + 6) % 7;
  const jstMidnight = Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate());
  const startMs = jstMidnight - daysSinceMonday * DAY_MS - JST_OFFSET_MS;
  return {
    lastWeekStart: new Date(startMs - WEEK_MS).toISOString(),
    weekStart: new Date(startMs).toISOString(),
    nextWeekStart: new Date(startMs + WEEK_MS).toISOString(),
  };
}
