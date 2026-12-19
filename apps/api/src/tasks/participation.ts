import type {
  ClosedReason,
  MyProgress,
  ProgressStatus,
  Submission,
  SubmissionImage,
  SubmissionImageType,
} from "@app/shared";
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { closedReasonsOf } from "./recruitment";

// メンバー本人の、参加・判定依頼・取り下げ・辞退（#10、仕様は #28 の「3. 完了までの流れ」）。
//
//   操作               いまの状態              変わったあと
//   参加する           未参加（募集中）        in_progress
//   判定をお願いする   in_progress             submitted
//   判定の依頼を取り下げる submitted           in_progress
//   辞退する           in_progress・submitted  released（理由は member）
//
// どの操作も「いまの状態がこれなら変える」という条件付きの 1 文で書き込む。
// 同時に押されて 1 行も変わらなかったときは成功にせず、なぜ変わらなかったかを 409 で返す。
// ポイントは運営の承認でだけ付く（#28）ので、ここでは台帳に触らない。
// どの書き込みにも「その人が有効（users.disabled_at IS NULL）」を条件に入れる。無効化は loadUser で弾くが、
// loadUser を通った直後に運営が無効にしたリクエストが、そのあと書き込めないようにするため。
//
// サイトで提出するタスク（#75）では、判定の依頼と同じ batch で提出物（submissions）を書き、辞退では同じ batch で消す。
// どちらも「先に提出物を書き（消し）、あとで状態を変える」順にし、両方の文に同じ条件を付ける。batch は 1 つのトランザクションで、
// あいだに別の書き込みは入らないので、両方が当たるか両方が当たらない。「この要求で変わった行」を日時の一致で見分けない
// （同じミリ秒に 2 つの要求が来ると、状態の変更に失敗した側の本文で提出物を置き換えてしまうため）。
// 画像つき（multipart）の判定の依頼と修正は submission-images.ts にある。辞退では、提出物より前に同じ条件で画像の行も消す（deleteImagesOnLeave）。
//
// 外れた人（released）を除くと、同じ人・同じタスクの進捗は 1 行まで（索引 progress_active_task_user_unique）。
// なので「本人の進捗」は task_id と user_id で 1 行に決まる。

/** 操作がうまくいかなかった理由。route でそのまま HTTP の応答にする */
export type ParticipationError =
  /** 操作した本人が、運営に無効にされている（リクエストの途中で無効にされた）。ログインしていない扱いにする */
  | { error: "unauthorized" }
  /** タスクがない */
  | { error: "not_found" }
  /** すでに参加中か承認待ち */
  | { error: "already_participating"; status: ProgressStatus }
  /** すでに完了している（同じタスクでポイントを得られるのは、取り消されていない付与 1 件まで） */
  | { error: "already_completed" }
  /** 募集していない。当てはまる理由をすべて返す */
  | { error: "not_recruiting"; closedReasons: ClosedReason[] }
  /** 参加していない（外れたあとも含む） */
  | { error: "not_participating" }
  /** いまの状態からは、その操作はできない */
  | { error: "invalid_transition"; status: ProgressStatus }
  /** 自分で作ったクイズには挑戦できない（#75）。403 にする */
  | { error: "own_quiz" }
  /** タスクの提出のしかたでは、その操作はできない（クイズのタスクでの判定の依頼、クイズでないタスクへの回答。#75） */
  | { error: "invalid_method" }
  /** 読んだあとにクイズの問題が編集された（#75）。読み直して答え直す */
  | { error: "quiz_changed" }
  /** 画像つきの提出・修正（#75）で、読んだあとに提出物が変わっていた（別のタブで直した・出し直したなど）。読み直してもらう */
  | { error: "edit_conflict" };

export type ParticipationResult = { ok: true; progress: MyProgress } | ParticipationError;

/** D1 が返す progress の 1 行（列名は DB のまま） */
export type ProgressDbRow = {
  id: string;
  task_id: string;
  status: ProgressStatus;
  released_reason: "member" | "admin" | null;
  created_at: string;
  updated_at: string;
};

export function toMyProgress(row: ProgressDbRow): MyProgress {
  return {
    id: row.id,
    taskId: row.task_id,
    status: row.status,
    releasedReason: row.released_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** その人が有効（運営に無効にされていない）か。?n はユーザーの ID の番号 */
export const userIsActive = (n: number) =>
  `EXISTS (SELECT 1 FROM users u WHERE u.id = ?${n} AND u.disabled_at IS NULL)`;

/** 外れた人を除く参加者の数（参加中・承認待ち・完了の合計）を数える SQL。定員はこれで数える */
const ACTIVE = "status != 'released'";

/** batch の n 文目が返した行。batch は流した文の数だけ結果を返すが、型の上ではないこともあるので、ここでならす */
export function rowsOf(results: readonly { results: unknown[] }[], n: number): unknown[] {
  return results[n]?.results ?? [];
}

/**
 * 失敗の理由を調べるための読み取り。書き込みと同じ batch（＝同じトランザクション）で流し、書き込みの直後の状態を読む。
 * 順に、タスクの状態（own_quiz は、本人が作ったクイズか。#75）、本人の外れていない進捗、本人が有効か
 */
export function diagnose(db: D1Database, taskId: string, userId: string) {
  return [
    db
      .prepare(
        `SELECT status, capacity, closes_at,
           (SELECT count(*) FROM progress WHERE task_id = ?1 AND ${ACTIVE}) AS participant_count,
           (submission_method = 'quiz' AND created_by IS NOT NULL AND created_by = ?2) AS own_quiz
         FROM tasks WHERE id = ?1`,
      )
      .bind(taskId, userId),
    db
      .prepare(`SELECT status FROM progress WHERE task_id = ?1 AND user_id = ?2 AND ${ACTIVE}`)
      .bind(taskId, userId),
    db.prepare(`SELECT ${userIsActive(1)} AS active`).bind(userId),
  ] as const;
}

/** diagnose の 3 つ目（本人が有効か）の結果。at は diagnose の 1 つ目の位置（書き込みが 1 文なら 1） */
function isActive(results: readonly { results: unknown[] }[], at = 1): boolean {
  return (rowsOf(results, at + 2)[0] as { active: number } | undefined)?.active === 1;
}

/** 書き込みが 0 行だったときの理由（判定依頼・取り下げ・辞退・提出物の修正で共通）。at は diagnose の 1 つ目の位置 */
export function transitionFailure(
  results: readonly { results: unknown[] }[],
  at: number,
): ParticipationError {
  if (!isActive(results, at)) return { error: "unauthorized" };
  if (rowsOf(results, at).length === 0) return { error: "not_found" };
  const current = (rowsOf(results, at + 1)[0] as { status: ProgressStatus } | undefined)?.status;
  if (!current) return { error: "not_participating" };
  return { error: "invalid_transition", status: current };
}

type TaskState = {
  status: string;
  capacity: number | null;
  closes_at: string | null;
  participant_count: number;
  own_quiz: number;
};

/**
 * 参加する。募集中で、まだ参加していなければ in_progress の進捗を作る。外れたあとの再参加も、新しい行を作る。
 * クイズ（#75）は、作った本人は挑戦できない。作成者が消えて created_by が NULL のクイズは、誰でも挑戦できる
 */
export async function join(
  db: D1Database,
  taskId: string,
  userId: string,
  now: string,
): Promise<ParticipationResult> {
  const results = await db.batch([
    // 募集中か（手動で終了していない・締め切り前・定員に空きがある）と、まだ参加していないかを、
    // 書き込む文の条件に入れる。D1 は書き込みを 1 つずつ流すので、最後の 1 枠に 2 人が同時に来ても、入るのは 1 人だけ
    db
      .prepare(
        `INSERT INTO progress (id, task_id, user_id, status, released_reason, created_at, updated_at)
         SELECT ?1, t.id, ?2, 'in_progress', NULL, ?3, ?3
         FROM tasks t
         WHERE t.id = ?4
           AND t.status = 'open'
           AND (t.closes_at IS NULL OR t.closes_at > ?3)
           AND (t.capacity IS NULL
             OR (SELECT count(*) FROM progress p WHERE p.task_id = t.id AND p.${ACTIVE}) < t.capacity)
           AND NOT EXISTS (
             SELECT 1 FROM progress p WHERE p.task_id = t.id AND p.user_id = ?2 AND p.${ACTIVE})
           AND ${userIsActive(2)}
           AND (t.submission_method != 'quiz' OR t.created_by IS NULL OR t.created_by != ?2)
         RETURNING *`,
      )
      .bind(crypto.randomUUID(), userId, now, taskId),
    ...diagnose(db, taskId, userId),
  ]);

  const row = rowsOf(results, 0)[0] as ProgressDbRow | undefined;
  if (row) return { ok: true, progress: toMyProgress(row) };

  if (!isActive(results)) return { error: "unauthorized" };
  const task = rowsOf(results, 1)[0] as TaskState | undefined;
  if (!task) return { error: "not_found" };
  // 参加済みなら、募集の状態より先にそれを伝える（満員のタスクに参加済みの人が押した場合など）
  const current = (rowsOf(results, 2)[0] as { status: ProgressStatus } | undefined)?.status;
  if (current === "completed") return { error: "already_completed" };
  if (current) return { error: "already_participating", status: current };
  // 自分で作ったクイズは、募集の状態に関係なく挑戦できないので、募集の理由より先に伝える
  if (task.own_quiz === 1) return { error: "own_quiz" };
  return {
    error: "not_recruiting",
    closedReasons: closedReasonsOf(
      { status: task.status, capacity: task.capacity, closesAt: task.closes_at },
      task.participant_count,
      now,
    ),
  };
}

/**
 * 本人の進捗の状態を from から to に変える。判定依頼・取り下げ・辞退で使う。
 * 募集の状態は見ない（募集終了後も、参加済みの人の操作は続けられる。#28）。
 * before は、状態を変える UPDATE の前に同じ batch で流す文（提出物の書き込み・削除）。UPDATE と同じ条件を付けて渡す
 */
export async function transition(
  db: D1Database,
  taskId: string,
  userId: string,
  from: readonly ProgressStatus[],
  to: { status: ProgressStatus; releasedReason: "member" | null },
  now: string,
  before: readonly D1PreparedStatement[] = [],
): Promise<ParticipationResult> {
  return (await transitionWithBefore(db, taskId, userId, from, to, now, before)).result;
}

/**
 * transition と同じ。あわせて before の各文が返した行も返す（辞退で消した画像の行を受け取り、R2 から消すため。#75）。
 * before の行は、状態を変えられなかったときも返るが、before には UPDATE と同じ条件を付けているので、そのときは空になる
 */
export async function transitionWithBefore(
  db: D1Database,
  taskId: string,
  userId: string,
  from: readonly ProgressStatus[],
  to: { status: ProgressStatus; releasedReason: "member" | null },
  now: string,
  before: readonly D1PreparedStatement[] = [],
): Promise<{ result: ParticipationResult; before: unknown[][] }> {
  const fromList = from.map((_, i) => `?${i + 6}`).join(", ");
  const results = await db.batch([
    ...before,
    db
      .prepare(
        `UPDATE progress SET status = ?1, released_reason = ?2, updated_at = ?3
         WHERE task_id = ?4 AND user_id = ?5 AND status IN (${fromList}) AND ${userIsActive(5)}
         RETURNING *`,
      )
      .bind(to.status, to.releasedReason, now, taskId, userId, ...from),
    ...diagnose(db, taskId, userId),
  ]);

  const at = before.length;
  const beforeRows = before.map((_, i) => rowsOf(results, i));
  const row = rowsOf(results, at)[0] as ProgressDbRow | undefined;
  if (row) return { result: { ok: true, progress: toMyProgress(row) }, before: beforeRows };
  return { result: transitionFailure(results, at + 1), before: beforeRows };
}

/** 本人の、そのタスクの進捗のうち、状態が statuses のどれかのものの ID を選ぶ SQL。?1 はタスク、?2 は本人 */
export const ownProgressIds = (statuses: readonly ProgressStatus[]) =>
  `SELECT id FROM progress WHERE task_id = ?1 AND user_id = ?2 AND status IN (${statuses
    .map((status) => `'${status}'`)
    .join(", ")}) AND ${userIsActive(2)}`;

/**
 * サイトで提出するタスクの「判定をお願いする」の、提出物の書き込み（transition の before に渡す）。
 * 状態を変える UPDATE と同じ「本人の進捗が参加中で、本人が有効」を条件にする。
 * 新しい行は版 1、取り下げたあとの出し直し（行が残っている）は本文を置き換えて版を 1 増やす（created_at は変えない）
 */
export function writeSubmissionOnSubmit(
  db: D1Database,
  taskId: string,
  userId: string,
  body: string,
  now: string,
) {
  // INSERT … SELECT に ON CONFLICT を付けるときは、構文の曖昧さを避けるため SELECT に WHERE が要る（ここでは必ずある）
  return db
    .prepare(
      `INSERT INTO submissions (progress_id, body, revision, created_at, updated_at)
       SELECT id, ?3, 1, ?4, ?4 FROM progress WHERE id IN (${ownProgressIds(["in_progress"])})
       ON CONFLICT(progress_id) DO UPDATE SET
         body = excluded.body, revision = submissions.revision + 1, updated_at = excluded.updated_at`,
    )
    .bind(taskId, userId, body, now);
}

/**
 * 辞退で外れる進捗の提出物を消す（transition の before に渡す）。
 * 状態を変える UPDATE と同じ「本人の進捗が参加中か承認待ちで、本人が有効」を条件にする（辞退が 0 行なら、これも 0 行）
 */
export function deleteSubmissionOnLeave(db: D1Database, taskId: string, userId: string) {
  return db
    .prepare(
      `DELETE FROM submissions WHERE progress_id IN (${ownProgressIds(["in_progress", "submitted"])})`,
    )
    .bind(taskId, userId);
}

/**
 * 辞退で外れる進捗の、添付した画像の行を消す（#75。transition の before に、提出物の削除より前に渡す）。
 * 条件は deleteSubmissionOnLeave と同じ。消した行（id と progress_id）を返すので、辞退できたらその分だけ R2 から消す
 */
export function deleteImagesOnLeave(db: D1Database, taskId: string, userId: string) {
  return db
    .prepare(
      `DELETE FROM submission_images WHERE progress_id IN (${ownProgressIds(["in_progress", "submitted"])})
       RETURNING id, progress_id`,
    )
    .bind(taskId, userId);
}

/** D1 が返す submission_images の 1 行のうち、応答に使う列（列名は DB のまま） */
export type SubmissionImageDbRow = {
  id: string;
  content_type: SubmissionImageType;
  byte_size: number;
};

export function toSubmissionImage(row: SubmissionImageDbRow): SubmissionImage {
  return { id: row.id, contentType: row.content_type, byteSize: row.byte_size };
}

export type EditSubmissionResult = { ok: true; submission: Submission } | ParticipationError;

/**
 * 承認待ちのあいだに、提出物の内容を直す（#75）。本人の、そのタスクの、承認待ちの進捗の提出物だけを書き換え、版を 1 増やす。
 * progress.updated_at（判定を依頼した日時。運営の一覧の並びに使う）は変えない。
 * 0 行なら同じ batch の読み取りで理由を分ける。承認待ちでも提出物の行がない（サイトで提出するタスクではない）ときは invalid_transition
 */
export async function editSubmission(
  db: D1Database,
  taskId: string,
  userId: string,
  body: string,
  now: string,
): Promise<EditSubmissionResult> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE submissions SET body = ?3, revision = revision + 1, updated_at = ?4
         WHERE progress_id IN (${ownProgressIds(["submitted"])})
         RETURNING body, revision, created_at, updated_at`,
      )
      .bind(taskId, userId, body, now),
    // 応答に載せる、添付してある画像（JSON の修正では画像を変えない。#75）。同じ batch で、直したあとの状態を読む
    db
      .prepare(
        `SELECT id, content_type, byte_size FROM submission_images
         WHERE progress_id IN (${ownProgressIds(["submitted"])}) ORDER BY position`,
      )
      .bind(taskId, userId),
    ...diagnose(db, taskId, userId),
  ]);

  const row = rowsOf(results, 0)[0] as
    | { body: string; revision: number; created_at: string; updated_at: string }
    | undefined;
  if (row) {
    return {
      ok: true,
      submission: {
        body: row.body,
        images: (rowsOf(results, 1) as SubmissionImageDbRow[]).map(toSubmissionImage),
        revision: row.revision,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
    };
  }
  return transitionFailure(results, 2);
}
