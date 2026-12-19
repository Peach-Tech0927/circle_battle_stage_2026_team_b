import { LIST_LIMIT, type MemberTaskList } from "@app/shared";
import { expect, test } from "vitest";
import { tasks } from "../src/db/schema";
import { insertMany, loginAsMember, send } from "./helpers";

// タスク一覧（GET /api/tasks）の件数の上限（#48）。
// 一覧は DB のすべてのタスクを数えるので、ほかのテストのタスクが混ざらないようファイルを分け、テストも 1 つにしている

/** i 番目のタスク。i が大きいほど新しい。番号を 0 埋めして、ID の並びも番号の順にする */
function taskRow(i: number, createdAt: string): typeof tasks.$inferInsert {
  return {
    id: `task-${String(i).padStart(4, "0")}`,
    title: `タスク ${i}`,
    description: "説明",
    rewardPoints: 10,
    createdAt,
    updatedAt: createdAt,
    type: "contribution",
  };
}

const minutesAfter = (minutes: number) =>
  new Date(Date.parse("2026-01-01T00:00:00.000Z") + minutes * 60_000).toISOString();

test("上限ちょうどなら全件を返して truncated は false、1 件超えたら新しい順に上限まで返して truncated は true", async () => {
  const member = await loginAsMember();
  const list = async () => {
    const res = await send("GET", "/api/tasks", member.cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as MemberTaskList;
  };

  // 0 〜 199 番目。0 と 1 は同じ作成日時にし、同時刻は ID 順で並ぶことも確かめる
  const rows = Array.from({ length: LIST_LIMIT }, (_, i) =>
    taskRow(i, minutesAfter(Math.max(i, 1))),
  );
  await insertMany(tasks, rows);

  const exact = await list();
  expect(exact.truncated).toBe(false);
  expect(exact.items).toHaveLength(LIST_LIMIT);

  // いちばん古い日時のタスクを 1 件足す。切り捨てられるのは並びの最後（いちばん古いもの）
  const oldest = taskRow(LIST_LIMIT, minutesAfter(0));
  await insertMany(tasks, [oldest]);

  const over = await list();
  expect(over.truncated).toBe(true);
  expect(over.items).toHaveLength(LIST_LIMIT);
  // 新しい順。同じ日時の 0 と 1 は ID 順（0 が先）
  const expected = Array.from({ length: LIST_LIMIT }, (_, k) => LIST_LIMIT - 1 - k);
  expected.splice(-2, 2, 0, 1);
  expect(over.items.map((task) => task.id)).toEqual(
    expected.map((i) => `task-${String(i).padStart(4, "0")}`),
  );
  expect(over.items.some((task) => task.id === oldest.id)).toBe(false);

  // 詳細には上限をかけない（一覧から外れたタスクも開ける）
  expect((await send("GET", `/api/tasks/${oldest.id}`, member.cookie)).status).toBe(200);
});
