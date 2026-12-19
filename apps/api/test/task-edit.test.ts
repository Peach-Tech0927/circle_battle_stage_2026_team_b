import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test } from "vitest";
import { tasks } from "../src/db/schema";
import { nextUpdatedAt, writeTaskEdit } from "../src/tasks/task-edit";
import { insertTask } from "./points-helpers";

// タスクの部分更新の書き込み（apps/api/src/tasks/task-edit.ts）。
// HTTP 越しでは「読む → 書く」のあいだに別の編集を割り込ませられないので、
// 読んだ更新日時を引数に取る書き込みを直接呼んで、競合と削除を見分けられるか確かめる

const db = () => drizzle(env.DB);

async function rowOf(taskId: string) {
  const [row] = await db().select().from(tasks).where(eq(tasks.id, taskId));
  return row;
}

describe("writeTaskEdit", () => {
  test("読んだときの更新日時のままなら、送った項目と更新日時だけを書き換える", async () => {
    const task = await insertTask("前の名前");
    const before = await rowOf(task.id);
    const now = new Date(Date.parse(task.updatedAt) + 1000);
    const result = await writeTaskEdit(db(), task.id, { title: "新しい名前" }, task.updatedAt, now);
    expect(result).toEqual({
      ok: true,
      task: { ...before, title: "新しい名前", updatedAt: now.toISOString() },
    });
  });

  test("読んだあとに別の編集が入っていたら edit_conflict で、何も書かない", async () => {
    const task = await insertTask("前の名前");
    // 別の編集が先に入り、更新日時が進んだ
    const other = new Date(Date.parse(task.updatedAt) + 1).toISOString();
    await db()
      .update(tasks)
      .set({ title: "別の編集", updatedAt: other })
      .where(eq(tasks.id, task.id));

    const result = await writeTaskEdit(
      db(),
      task.id,
      { title: "古い値で確かめた編集" },
      task.updatedAt,
      new Date(),
    );
    expect(result).toEqual({ ok: false, error: "edit_conflict" });
    expect(await rowOf(task.id)).toMatchObject({ title: "別の編集", updatedAt: other });
  });

  test("読んだあとにタスクが消されていたら not_found", async () => {
    const task = await insertTask();
    await db().delete(tasks).where(eq(tasks.id, task.id));
    const result = await writeTaskEdit(db(), task.id, { title: "x" }, task.updatedAt, new Date());
    expect(result).toEqual({ ok: false, error: "not_found" });
  });
});

describe("nextUpdatedAt", () => {
  const previous = "2026-12-19T00:00:00.000Z";

  test("いまが前の値より後なら、いま", () => {
    expect(nextUpdatedAt(previous, new Date("2026-12-19T00:00:05.000Z"))).toBe(
      "2026-12-19T00:00:05.000Z",
    );
  });

  test.each(["2026-12-19T00:00:00.000Z", "2026-12-18T00:00:00.000Z"])(
    "いまが前の値と同じか前（%s）なら、前の値の 1 ミリ秒後",
    (now) => {
      expect(nextUpdatedAt(previous, new Date(now))).toBe("2026-12-19T00:00:00.001Z");
    },
  );

  test("前の値が日時として読めなければ、いま", () => {
    expect(nextUpdatedAt("not-a-date", new Date(previous))).toBe(previous);
  });
});
