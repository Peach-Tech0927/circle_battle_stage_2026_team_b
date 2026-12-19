import { growthLimitIssues, type GrowthLimitIssue, type UpdateTaskInput } from "@app/shared";
import { and, eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { tasks } from "../db/schema";

type TaskRow = typeof tasks.$inferSelect;

/** 編集の結果。ルートはこれを 200 / 400 / 404 / 409 に写すだけ */
export type TaskEditResult =
  | { ok: true; task: TaskRow }
  | { ok: false; error: "not_found" }
  | { ok: false; error: "invalid_input"; issues: GrowthLimitIssue[] }
  | { ok: false; error: "edit_conflict" };

/**
 * 新しい更新日時。いまが前の値より後ならいま、そうでなければ前の値の 1 ミリ秒後にする。
 * 同じミリ秒に 2 回編集されたり、時計が戻ったりしても、更新日時が必ず進むようにするため
 * （次の編集が「読んだ更新日時のままなら書く」で競合を見分けるので、同じ値に戻ると見分けられない）
 */
export function nextUpdatedAt(previous: string, now: Date): string {
  const previousTime = Date.parse(previous);
  // 手で書き換えたなどで日時として読めない値なら、いまにする（1 ミリ秒後を作れず 500 になるのを避ける）
  return Number.isNaN(previousTime) || now.getTime() > previousTime
    ? now.toISOString()
    : new Date(previousTime + 1).toISOString();
}

/**
 * タスクを部分更新する。送った項目だけを変え、省いた項目は変えない。
 * 項目どうしの決まり（成長タスクは定員・締め切りなし）は、DB の今の値と送った値を合わせた結果で確かめる。
 * 作成だけの決まり（締め切りは未来だけ）はここでは確かめない（編集で過去にするのは「その場で締め切る」操作として許す）
 */
export async function editTask(
  db: DrizzleD1Database,
  taskId: string,
  input: UpdateTaskInput,
  now: Date,
): Promise<TaskEditResult> {
  const [current] = await db
    .select({
      type: tasks.type,
      capacity: tasks.capacity,
      closesAt: tasks.closesAt,
      updatedAt: tasks.updatedAt,
    })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .limit(1);
  if (!current) return { ok: false, error: "not_found" };

  if (current.type === "growth") {
    // null は「なしに戻す」という値なので、?? ではなく「送られたかどうか」で今の値と合わせる
    const merged = {
      capacity: input.capacity !== undefined ? input.capacity : current.capacity,
      closesAt: input.closesAt !== undefined ? input.closesAt : current.closesAt,
    };
    const issues = growthLimitIssues(merged);
    if (issues.length > 0) return { ok: false, error: "invalid_input", issues };
  }

  return writeTaskEdit(db, taskId, input, current.updatedAt, now);
}

/**
 * 読んだときの更新日時のままなら、送られた項目と更新日時だけを書き換える。
 * 読んでから書くまでのあいだに別の編集が入っていたら書かずに edit_conflict を返す
 * （項目どうしの決まりを、古い値と合わせて確かめたことになるため）。
 * 守るのはこのサーバーの中の「読む → 書く」のあいだだけで、古い画面からの編集は見分けない
 */
export async function writeTaskEdit(
  db: DrizzleD1Database,
  taskId: string,
  input: UpdateTaskInput,
  readUpdatedAt: string,
  now: Date,
): Promise<TaskEditResult> {
  // batch は 1 つのトランザクションで順に流れるので、更新と「残っているか」の読み取りのあいだにほかの書き込みは入らない
  const [updatedRows, remainingRows] = await db.batch([
    db
      .update(tasks)
      .set({ ...input, updatedAt: nextUpdatedAt(readUpdatedAt, now) })
      .where(and(eq(tasks.id, taskId), eq(tasks.updatedAt, readUpdatedAt)))
      .returning(),
    db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).limit(1),
  ]);

  const [task] = updatedRows;
  if (task) return { ok: true, task };
  // 行が残っているのに書けなかったのは、あいだに別の編集が入ったから。行がなければ消された
  if (remainingRows.length > 0) return { ok: false, error: "edit_conflict" };
  return { ok: false, error: "not_found" };
}
