import { type MemberTaskList, memberTaskListSchema } from "@app/shared";
import { client, responseError } from "./api";

// タスクの一覧の取得。メンバーのタスク一覧（TasksPage）と運営のタスク一覧（AdminTasksPage）で共有する。

/** タスクの一覧（新しい順）。失敗した応答は例外にし、401 は LoadError がログインし直す案内にできるようにする */
export async function fetchTasks(): Promise<MemberTaskList> {
  const res = await client.api.tasks.$get();
  if (!res.ok) throw responseError(res.status);
  return memberTaskListSchema.parse(await res.json());
}
