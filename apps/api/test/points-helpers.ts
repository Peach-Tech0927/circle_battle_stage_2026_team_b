import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { vi } from "vitest";
import { tasks } from "../src/db/schema";
import { insertGrant, insertProgress } from "./helpers";

// 台帳を読む API（ランキング・タイムライン・マイページなど）のテストで使う道具

/**
 * 「いま」を固定する。Date だけを差し替え、タイマーは本物のままにする（D1 の呼び出しを止めないため）。
 * login() はセッションの期限を「いま」から決めるので、必ず login() より先に呼ぶ
 */
export function freezeTime(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(iso));
}

/** タスクを DB に直接 1 件入れる。進捗の行が参照するためだけのもの */
export async function insertTask(title = "タスク") {
  const now = new Date().toISOString();
  const [row] = await drizzle(env.DB)
    .insert(tasks)
    .values({
      id: crypto.randomUUID(),
      title,
      description: "説明",
      rewardPoints: 10,
      createdAt: now,
      updatedAt: now,
      type: "growth",
    })
    .returning();
  if (!row) throw new Error("テスト用のタスクを作れませんでした");
  return row;
}

/**
 * その人に付与の行を 1 行入れる。完了した進捗とタスクも一緒に作る。
 * 同じ人・同じタスクで有効な進捗は 1 件までなので、付与のたびに新しいタスクを作る
 */
export async function grantTo(
  userId: string,
  points: number,
  createdAt: string,
  taskTitle = "タスク",
) {
  const task = await insertTask(taskTitle);
  const progressRow = await insertProgress(task.id, userId, "completed");
  return insertGrant(progressRow, points, { createdAt, taskTitle });
}
