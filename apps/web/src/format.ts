import { sanitizeProfileName } from "@app/shared";

// 画面に出す日時・ポイント・順位・名前の書き方。どの画面も同じ表記になるよう、ここにまとめる。
// 日時は、見ている人の端末のタイムゾーンに関係なく、日本時間で出す（週の区切りも日本時間のため）。

const DAY_MS = 24 * 60 * 60 * 1000;

const dateTimeFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const dayFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
  weekday: "short",
});

/** formatToParts の結果から、種類ごとの値を引けるようにする */
function partsOf(format: Intl.DateTimeFormat, date: Date): Record<string, string> {
  const parts: Record<string, string> = {};
  for (const part of format.formatToParts(date)) parts[part.type] = part.value;
  return parts;
}

/** ISO 8601 の日時を「2026年12月19日 18:05」の形にする（日本時間） */
export function formatDateTime(iso: string): string {
  const p = partsOf(dateTimeFormat, new Date(iso));
  return `${p.year}年${p.month}月${p.day}日 ${p.hour}:${p.minute}`;
}

const monthDayFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  month: "numeric",
  day: "numeric",
});

/** ISO 8601 の日時を「12月19日」の形にする（日本時間）。運営に参加を取り消された日に使う */
export function formatMonthDay(iso: string): string {
  const p = partsOf(monthDayFormat, new Date(iso));
  return `${p.month}月${p.day}日`;
}

/** 日付を「12月14日（月）」の形にする（日本時間） */
function formatDay(date: Date): string {
  const p = partsOf(dayFormat, date);
  return `${p.month}月${p.day}日（${p.weekday}）`;
}

/**
 * 週の期間を「12月14日（月）〜12月20日（日）」の形にする。
 * 応答の nextWeekStart は翌週の月曜 0:00 なので、1 日前の日付を終わりの日として出す
 */
export function formatWeekRange(weekStart: string, nextWeekStart: string): string {
  const end = new Date(new Date(nextWeekStart).getTime() - DAY_MS);
  return `${formatDay(new Date(weekStart))}〜${formatDay(end)}`;
}

/** ポイントを「120pt」の形にする。今週の合計はマイナスになることがある */
export function formatPoints(points: number): string {
  return `${points}pt`;
}

/** 増減としてのポイントを「+10pt」「-10pt」の形にする（獲得・取り消し・伸び） */
export function formatSignedPoints(points: number): string {
  return `${points > 0 ? "+" : ""}${points}pt`;
}

/**
 * お知らせの見出しに出す増減を「+10pt」「−10pt」の形にする（#61）。
 * お知らせの文の決まりで、マイナスは記号の「−」（U+2212）にする。ほかの画面の増減（formatSignedPoints）は「-」のまま
 */
export function formatPointsChange(points: number): string {
  if (points < 0) return `−${-points}pt`;
  return formatSignedPoints(points);
}

/**
 * ポイントを読み上げ用の文にする（「120ポイント」「マイナス10ポイント」、signed なら「プラス10ポイント」）。
 * 「pt」「-」「+」は、読み上げソフトによって「ピーティー」「ハイフン」と読まれたり、読まれなかったりするため、
 * 見える文字（formatPoints・formatSignedPoints）は隠し、代わりにこの文を読ませる（components/Points.tsx）
 */
export function pointsSpeech(points: number, signed = false): string {
  if (points < 0) return `マイナス${-points}ポイント`;
  if (signed && points > 0) return `プラス${points}ポイント`;
  return `${points}ポイント`;
}

/** 順位を「3位」の形にする。合計が 0 以下で順位がない（null）ときは「なし」（記号の「—」は読み上げで読まれないことがあるため） */
export function formatRank(rank: number | null): string {
  return rank === null ? "なし" : `${rank}位`;
}

/**
 * 画面に出す名前。どの画面もこの関数を通す。
 * 表示名は、ログインで保存するときと同じ sanitizeProfileName（@app/shared）で整える。
 * 制御文字と、文字の並ぶ向きを変える制御文字（混ざっていると、隣に並ぶ「◯◯ さんの『タスク名』」などの見え方まで入れ替わる）を取り除き、
 * 整えたあとに空や見えない文字だけ（空白・ゼロ幅スペースなど）になる人と、表示名がない人は、GitHub のユーザー名を出す。
 * 保存するときにも整えているが、整える前に保存された名前があるので、表示の前にも通す
 */
export function displayName(user: { name: string | null; githubUsername: string }): string {
  return sanitizeProfileName(user.name) ?? user.githubUsername;
}
