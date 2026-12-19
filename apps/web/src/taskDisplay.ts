import type { ClosedReason, MemberTask, ProgressStatus, TaskType } from "@app/shared";
import type { BadgeTone } from "./components/Badge";
import { formatDateTime } from "./format";

// タスクの一覧・詳細で共通に使う、タスク固有の言葉の決まり。日時やポイントの書き方は format.ts のものを使う。

/** 募集の状態。満員だけが理由なら「満員」、手動終了・締め切りを含めば「募集終了」 */
export function recruitmentLabel(task: Pick<MemberTask, "closedReasons">): string {
  if (task.closedReasons.length === 0) return "募集中";
  if (task.closedReasons.every((reason) => reason === "capacity_reached")) return "満員";
  return "募集終了";
}

/** 参加人数。定員があれば「3 / 5 人」 */
export function participantLabel(task: Pick<MemberTask, "participantCount" | "capacity">): string {
  return task.capacity === null
    ? `${task.participantCount} 人`
    : `${task.participantCount} / ${task.capacity} 人`;
}

/** 締め切り。成長タスクなど、締め切りがなければ「なし」 */
export function closesAtLabel(task: Pick<MemberTask, "closesAt">): string {
  return task.closesAt === null ? "なし" : formatDateTime(task.closesAt);
}

/** 募集の状態のラベルの色。募集中は緑、満員は橙、募集終了は灰色（言葉は recruitmentLabel と同じ決まり） */
export function recruitmentTone(task: Pick<MemberTask, "closedReasons">): BadgeTone {
  const label = recruitmentLabel(task);
  if (label === "募集中") return "success";
  if (label === "満員") return "full";
  return "neutral";
}

/**
 * 一覧で控えめ（灰色の地・影なし・薄い文字）に出すか。募集していないうえに、自分が参加中・承認待ちでないとき。
 * 自分が取り組んでいるタスクは、満員や募集終了でも、目立つまま出す（灰色にすると、終わったタスクに見えるため）
 */
export function isSubdued(task: Pick<MemberTask, "recruitmentStatus" | "myProgress">): boolean {
  if (task.recruitmentStatus === "open") return false;
  return task.myProgress === null || task.myProgress.status === "completed";
}

/** 一覧の並び。low に当てはまるタスクを後ろに回し、それぞれの中は元の順（API の新しい順）のままにする */
function moveToEnd(tasks: MemberTask[], low: (task: MemberTask) => boolean): MemberTask[] {
  return [...tasks.filter((task) => !low(task)), ...tasks.filter(low)];
}

/**
 * メンバーの一覧の並び。控えめに出すタスク（isSubdued。満員・募集終了）を後ろに回す。
 * 自分が取り組んでいるタスクは、満員になっても前に残る（定員 1 のタスクに参加した直後に、自分の行が下へ沈まないように）
 */
export const sortForMember = (tasks: MemberTask[]) => moveToEnd(tasks, isSubdued);

/** 運営の一覧の並び。募集していないタスク（満員・募集終了）を後ろに回す */
export const sortForAdmin = (tasks: MemberTask[]) =>
  moveToEnd(tasks, (task) => task.recruitmentStatus !== "open");

/** 進捗の状態の名前 */
const progressStatusLabels: Record<ProgressStatus, string> = {
  in_progress: "参加中",
  submitted: "承認待ち",
  completed: "完了",
  released: "参加していない",
};

/** 自分の状態。一覧・詳細の myProgress は外れた進捗を返さないので、null は「未参加」 */
export function myStatusLabel(myProgress: MemberTask["myProgress"]): string {
  return myProgress === null ? "未参加" : progressStatusLabels[myProgress.status];
}

/**
 * 自分の状態のラベルの色。承認待ちは黄、参加中は線、完了は緑、未参加は灰色。
 * 状態だけを見るので、マイページの取り組み中のタスク（ActiveTask）にも使える
 */
export function myStatusTone(
  myProgress: Pick<NonNullable<MemberTask["myProgress"]>, "status"> | null,
): BadgeTone {
  switch (myProgress?.status) {
    case "submitted":
      return "waiting";
    case "in_progress":
      return "outline";
    case "completed":
      return "success";
    default:
      return "neutral";
  }
}

/** 参加のボタンの文言。成長タスクは「挑戦する」 */
export function joinLabel(type: TaskType): string {
  return type === "growth" ? "挑戦する" : "やります";
}

/** 募集していない理由ごとの文 */
const closedReasonMessages: Record<ClosedReason, string> = {
  manual: "募集が終了しました。",
  deadline_passed: "締め切りを過ぎました。",
  capacity_reached: "定員に達しました。",
};

/** 参加の API が 409 で返す本文のうち、文を選ぶのに使う部分 */
export type ConflictBody = {
  error: string;
  status?: ProgressStatus;
  closedReasons?: readonly ClosedReason[];
};

/** 参加・判定依頼・取り下げ・辞退が 409 で断られたときに出す文。エラー名ごとに言い分ける */
export function conflictMessage(body: ConflictBody): string {
  switch (body.error) {
    case "already_participating":
      return body.status
        ? `すでに参加しています（いまの状態: ${progressStatusLabels[body.status]}）。`
        : "すでに参加しています。";
    case "already_completed":
      return "このタスクはすでに完了しています。";
    case "not_recruiting": {
      const reasons = (body.closedReasons ?? []).map((reason) => closedReasonMessages[reason]);
      return reasons.length > 0 ? reasons.join("") : "いまは募集していません。";
    }
    case "not_participating":
      return "このタスクに参加していません。";
    case "invalid_transition":
      return body.status
        ? `いまの状態（${progressStatusLabels[body.status]}）では、この操作はできません。`
        : "いまの状態では、この操作はできません。";
    // クイズ（#75）
    case "own_quiz":
      return "自分で作ったクイズには挑戦できません。";
    case "invalid_method":
      return "このタスクの提出のしかたでは、この操作はできません。";
    case "quiz_changed":
      return "問題が更新されました。読み直してください。";
    case "edit_conflict":
      return "ほかの画面で、提出した内容が変わっていました。";
    default:
      return "ほかの操作で状態が変わったため、操作できませんでした。";
  }
}
