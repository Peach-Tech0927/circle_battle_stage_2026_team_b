import { isInvisibleOnly } from "@app/shared";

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

/** 順位を「3位」の形にする。合計が 0 以下で順位がない（null）ときは「—」 */
export function formatRank(rank: number | null): string {
  return rank === null ? "—" : `${rank}位`;
}

/**
 * 文字の並ぶ向きを変える制御文字（U+202A〜202E、U+2066〜2069、U+200E、U+200F、U+061C）。
 * 名前に混ざっていると、隣に並ぶ文（「◯◯ さんの『タスク名』」など）の見え方まで入れ替わるので、表示の前に取り除く
 */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;

/**
 * 画面に出す名前。どの画面もこの関数を通す。
 * GitHub の表示名がない人と、表示名が見えない文字だけ（空・空白・ゼロ幅スペースなど。向きの制御文字を除いたあと）の人は、
 * GitHub のユーザー名を出す。見えない文字だけかは、タスクのタイトル・説明の検証と同じ isInvisibleOnly で決める
 */
export function displayName(user: { name: string | null; githubUsername: string }): string {
  const name = user.name?.replace(BIDI_CONTROLS, "").trim();
  return name && !isInvisibleOnly(name) ? name : user.githubUsername;
}
