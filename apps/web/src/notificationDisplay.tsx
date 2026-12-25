import type { NotificationItem, NotificationKind } from "@app/shared";
import { formatPoints, formatPointsChange, pointsSpeech } from "./format";

// お知らせの一覧に出す言葉（#61）。種類のラベルと、見出しの文をここで決める。
// 見出しの文は API が返すタスク名（出会いの付与では相手の表示名）と点数から、画面で組み立てる。タスク名のかっこは『』。

/** 一覧の行に出す、種類のラベル */
export const NOTIFICATION_KIND_LABELS: Record<NotificationKind, string> = {
  announcement: "お知らせ",
  task_published: "新しいタスク",
  approved: "承認",
  rejected: "非承認",
  removed: "参加の取り消し",
  reversed: "承認の取り消し",
  encounter_granted: "出会い",
  returned: "差し戻し",
  admin_granted: "運営",
};

/**
 * 見出しのうしろに付ける点数。見える文字は「（+10pt）」「（−10pt）」のまま、読み上げでは「プラス10ポイント」のように読ませる
 * （Points と同じく、見える文字を aria-hidden にして、読み上げ用の文を sr-only で隣に置く）
 */
function PointsSuffix({ text, speech }: { text: string; speech: string }) {
  return (
    <>
      <span aria-hidden="true">（{text}）</span>
      <span className="sr-only">（{speech}）</span>
    </>
  );
}

/**
 * 一覧の行の見出しの文。
 *   announcement   … お知らせのタイトル
 *   task_published … 新しいタスク『タスク名』が公開されました（10pt）
 *   approved       … 『タスク名』が承認されました（+10pt）
 *   rejected       … 『タスク名』は非承認になりました
 *   removed        … 『タスク名』の参加から外されました
 *   reversed       … 『タスク名』の承認が取り消されました（−10pt）
 *   encounter_granted … 相手の名前 さんと会いました（+10pt）（ホームのお祝いのカードと同じ言い方。名前は付与した時点の写し）
 *   returned       … 『タスク名』の判定の依頼が差し戻されました
 *   admin_granted  … 運営になりました（title は使わず、固定の文）
 */
export function NotificationHeadline({
  item,
}: {
  item: Pick<NotificationItem, "kind" | "title" | "points">;
}) {
  const { title, points } = item;
  switch (item.kind) {
    case "announcement":
      return <>{title}</>;
    case "task_published":
      return (
        <>
          新しいタスク『{title}』が公開されました
          {points !== null && (
            <PointsSuffix text={formatPoints(points)} speech={pointsSpeech(points)} />
          )}
        </>
      );
    case "approved":
    case "reversed":
      return (
        <>
          『{title}』{item.kind === "approved" ? "が承認されました" : "の承認が取り消されました"}
          {points !== null && (
            <PointsSuffix text={formatPointsChange(points)} speech={pointsSpeech(points, true)} />
          )}
        </>
      );
    case "rejected":
      return <>『{title}』は非承認になりました</>;
    case "removed":
      return <>『{title}』の参加から外されました</>;
    case "encounter_granted":
      return (
        <>
          {title} さんと会いました
          {points !== null && (
            <PointsSuffix text={formatPointsChange(points)} speech={pointsSpeech(points, true)} />
          )}
        </>
      );
    case "returned":
      return <>『{title}』の判定の依頼が差し戻されました</>;
    case "admin_granted":
      return <>運営になりました</>;
  }
}

/**
 * 行を押した先。手で書いたお知らせは詳細、出会いの付与はマイページ（獲得の履歴に出会いの行が並ぶ）、
 * 運営になったは運営の画面のホーム、それ以外はタスクの詳細。
 * タスクがなければ null（押せない行にする）
 */
export function notificationTarget(item: Pick<NotificationItem, "id" | "kind" | "taskId">) {
  if (item.kind === "announcement") return `/notifications/${encodeURIComponent(item.id)}`;
  if (item.kind === "encounter_granted") return "/me";
  if (item.kind === "admin_granted") return "/admin";
  return item.taskId === null ? null : `/tasks/${encodeURIComponent(item.taskId)}`;
}
