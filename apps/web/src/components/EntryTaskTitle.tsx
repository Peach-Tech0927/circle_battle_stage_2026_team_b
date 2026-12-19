import { TextLink } from "./TextLink";

/**
 * 獲得の行（みんなの獲得・獲得履歴）のタスク名。どのタスクか分かる行なら、そのタスクへのリンクにする。
 * 名前は付与した時点のもので、いまのタスク名とは違うことがある。
 * 獲得の行があるタスクは削除できないので、リンク先がなくなることはない。出会いの行には使わない
 */
export function EntryTaskTitle({ item }: { item: { taskId: string | null; taskTitle: string } }) {
  const title = `『${item.taskTitle}』`;
  if (item.taskId === null) return title;
  return <TextLink to={`/tasks/${encodeURIComponent(item.taskId)}`}>{title}</TextLink>;
}
