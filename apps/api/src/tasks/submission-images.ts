import type { MyProgress, ProgressStatus, Submission, SubmissionImageType } from "@app/shared";
import type { D1Database, D1PreparedStatement, R2Bucket } from "@cloudflare/workers-types";
import { runAfterResponse } from "../discord/notify";
import {
  diagnose,
  type ParticipationError,
  type ProgressDbRow,
  rowsOf,
  type SubmissionImageDbRow,
  toMyProgress,
  toSubmissionImage,
  transitionFailure,
} from "./participation";

// 提出物に添付する画像（#75 の PR 2）。中身は R2 の submissions/<progress_id>/<id> に置き、D1 の submission_images に見出しを持つ。
// R2 と D1 は同じトランザクションにできないので、D1 を正とし、R2 の後始末は失敗しうる前提で作る。
//
// 書き込みの順は「検証 → R2 に置く → D1 の batch → 後始末」。
// batch の中は PR 1 と同じく「先に書き、同じ条件を付ける」。どの文にも同じ前提（premise）を付ける:
//   この要求の前に読んだ進捗（ID で固定）が、本人の・そのタスクの・決まった状態のもので、本人が有効で、
//   提出物の版が読んだときの値と同じ（行がなかったなら、いまも行がない）。
// 進捗の ID で固定するのは、R2 のキーに進捗の ID を使うため（読んだあとに辞退 → 参加し直しが入ると、
// 版の値だけでは見分けられず、別の進捗に画像の行が付いてしまう）。
// 画像の行は、いったん全部消してから、最後に残す並び（残す画像 + 新しい画像）を入れ直す
// （順に UPDATE すると (progress_id, position) の一意に当たるため）。残す画像は、同じ ID と、読んだときの種類・大きさで入れ直す。
//
// 判定の依頼（POST。参加中 → 承認待ち）: 画像の行を消す → 入れ直す → 状態を変える → 本文を書く（版を進める）。
//   状態を変える文までは、前提が「参加中」で、どの文も前提の列を変えない（状態を変える文が最後に変える）。
//   本文の文だけは、状態を変えたあとに流すので、前提を「承認待ち」にする。読んだときに参加中だった進捗が、この要求のほかの書き込みで
//   「承認待ちで、版が読んだときのまま」になることはない（参加中から承認待ちになるのは判定の依頼だけで、サイトで提出するタスクの判定の依頼は
//   必ず版を進める（行を作る）ため）。なので、本文の文が当たるのは、この要求の状態の変更が当たったときだけ。
//   外部キーを submissions ではなく progress に向けているのは、初めての提出で、本文の行より先に画像の行を書くため。
// 修正（PUT。承認待ちのまま）: 画像の行を消す → 入れ直す → 本文を書く（版を進める）。前提は「承認待ちで、版が送られた revision と同じ」。
//   版を変える本文の文が最後なので、どの文も同じ前提のままで流せる。
//
// 後始末:
//   - batch が 0 行だった（前提が崩れていた）ときは、いま置いた R2 のオブジェクトを消す。
//   - batch が例外を投げたときは、書き込まれたかどうかが分からないことがあるので、今回の画像の ID が D1 にあるかを読み、
//     無いと確かめられたときだけ消す（確かめられなければ残す。行のないオブジェクトが残るのは許容する）。
//   - 成功したら、置き換えで要らなくなったオブジェクト（消した行のうち、残さなかったもの）を応答のあとに消す。

/** R2 のキー。行から組み立てる */
export function imageKey(progressId: string, imageId: string): string {
  return `submissions/${progressId}/${imageId}`;
}

/** R2 から消す画像 1 枚（行の ID と進捗の ID） */
export type ImageRef = { id: string; progressId: string };

/** R2 からまとめて消す。失敗はログに残し、例外は投げない（D1 を正とし、行のないオブジェクトが残るのは許容する） */
export async function deleteImageObjects(bucket: R2Bucket, refs: readonly ImageRef[]) {
  if (refs.length === 0) return;
  try {
    await bucket.delete(refs.map((ref) => imageKey(ref.progressId, ref.id)));
  } catch (error) {
    console.error(
      "提出物の画像を R2 から消せませんでした",
      error instanceof Error ? error.name : error,
    );
  }
}

/** 応答のあとに R2 から消す（辞退・非承認・無効化・タスクの削除と、置き換えで要らなくなった画像） */
export function deleteImageObjectsAfterResponse(
  c: {
    readonly env: { SUBMISSION_IMAGES: R2Bucket };
    readonly executionCtx: { waitUntil(promise: Promise<unknown>): void };
  },
  refs: readonly ImageRef[],
) {
  if (refs.length === 0) return;
  runAfterResponse(c, deleteImageObjects(c.env.SUBMISSION_IMAGES, refs));
}

/** DELETE … RETURNING id, progress_id の行を ImageRef にする */
export function toImageRefs(rows: readonly unknown[]): ImageRef[] {
  return (rows as { id: string; progress_id?: string; progressId?: string }[]).map((row) => ({
    id: row.id,
    progressId: row.progress_id ?? row.progressId ?? "",
  }));
}

/** 受け取って種類を見分けた、新しい画像 1 枚 */
export type NewImage = { file: File; contentType: SubmissionImageType; byteSize: number };

/** 書き込みの前に読む、本人のそのタスクの外れていない進捗と、提出物の版・添付してある画像 */
type OwnSubmission = {
  progressId: string;
  status: ProgressStatus;
  /** 提出物の版。提出物の行がなければ null */
  revision: number | null;
  images: { id: string; contentType: SubmissionImageType; byteSize: number; createdAt: string }[];
};

async function readOwnSubmission(
  db: D1Database,
  taskId: string,
  userId: string,
): Promise<OwnSubmission | null> {
  const [progressRows, imageRows] = await db.batch([
    db
      .prepare(
        `SELECT p.id AS progress_id, p.status, s.revision
         FROM progress p LEFT JOIN submissions s ON s.progress_id = p.id
         WHERE p.task_id = ?1 AND p.user_id = ?2 AND p.status != 'released'`,
      )
      .bind(taskId, userId),
    db
      .prepare(
        `SELECT i.id, i.content_type, i.byte_size, i.created_at
         FROM submission_images i JOIN progress p ON p.id = i.progress_id
         WHERE p.task_id = ?1 AND p.user_id = ?2 AND p.status != 'released'
         ORDER BY i.position`,
      )
      .bind(taskId, userId),
  ]);
  const row = progressRows?.results[0] as
    | { progress_id: string; status: ProgressStatus; revision: number | null }
    | undefined;
  if (!row) return null;
  return {
    progressId: row.progress_id,
    status: row.status,
    revision: row.revision,
    images: ((imageRows?.results ?? []) as (SubmissionImageDbRow & { created_at: string })[]).map(
      (image) => ({
        id: image.id,
        contentType: image.content_type,
        byteSize: image.byte_size,
        createdAt: image.created_at,
      }),
    ),
  };
}

/**
 * 前提の条件。「進捗（ID で固定）が本人の・そのタスクの・status の状態で、本人が有効で、提出物の版が revision」。
 * revision が null なら「提出物の行がない」。値は ? で、binds の順に渡す
 */
function premise(
  target: { progressId: string; taskId: string; userId: string },
  status: ProgressStatus,
  revision: number | null,
) {
  const revisionSql =
    revision === null
      ? "NOT EXISTS (SELECT 1 FROM submissions s WHERE s.progress_id = p.id)"
      : "EXISTS (SELECT 1 FROM submissions s WHERE s.progress_id = p.id AND s.revision = ?)";
  return {
    sql: `EXISTS (SELECT 1 FROM progress p
      WHERE p.id = ? AND p.task_id = ? AND p.user_id = ? AND p.status = ?
        AND EXISTS (SELECT 1 FROM users u WHERE u.id = p.user_id AND u.disabled_at IS NULL)
        AND ${revisionSql})`,
    binds: [
      target.progressId,
      target.taskId,
      target.userId,
      status,
      ...(revision === null ? [] : [revision]),
    ],
  };
}

/** 入れ直す画像 1 枚（残す画像と新しい画像） */
type FinalImage = {
  id: string;
  contentType: SubmissionImageType;
  byteSize: number;
  createdAt: string;
};

/** 画像の行を全部消す文と、最後の並びを入れ直す文。どれにも同じ前提を付ける */
function imageStatements(
  db: D1Database,
  progressId: string,
  where: { sql: string; binds: unknown[] },
  finalImages: readonly FinalImage[],
): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `DELETE FROM submission_images WHERE progress_id = ? AND ${where.sql} RETURNING id, progress_id`,
      )
      .bind(progressId, ...where.binds),
    ...finalImages.map((image, position) =>
      db
        .prepare(
          `INSERT INTO submission_images (id, progress_id, position, content_type, byte_size, created_at)
           SELECT ?, ?, ?, ?, ?, ? WHERE ${where.sql}`,
        )
        .bind(
          image.id,
          progressId,
          position,
          image.contentType,
          image.byteSize,
          image.createdAt,
          ...where.binds,
        ),
    ),
  ];
}

/** 新しい画像を R2 に置く。途中で失敗したら、置いた分を消してから投げ直す */
async function putImages(
  bucket: R2Bucket,
  progressId: string,
  images: readonly (NewImage & { id: string })[],
) {
  const placed: ImageRef[] = [];
  try {
    for (const image of images) {
      await bucket.put(imageKey(progressId, image.id), await image.file.arrayBuffer(), {
        httpMetadata: { contentType: image.contentType },
      });
      placed.push({ id: image.id, progressId });
    }
  } catch (error) {
    await deleteImageObjects(bucket, placed);
    throw error;
  }
}

/** batch が例外を投げたとき。今回の画像の ID が D1 に無いと確かめられたときだけ、R2 から消す */
async function cleanUpAfterError(bucket: R2Bucket, db: D1Database, placed: readonly ImageRef[]) {
  if (placed.length === 0) return;
  try {
    const found = await db
      .prepare(`SELECT id FROM submission_images WHERE id IN (${placed.map(() => "?").join(", ")})`)
      .bind(...placed.map((ref) => ref.id))
      .all();
    if (found.results.length === 0) await deleteImageObjects(bucket, placed);
  } catch (error) {
    console.error(
      "提出物の画像が保存されたか確かめられなかったので、R2 に残します",
      error instanceof Error ? error.name : error,
    );
  }
}

/** 入力の誤り（400）。issues は zod の issue と同じ形 */
export type ImageInputError = {
  error: "invalid_input";
  issues: { code: string; path: PropertyKey[]; message: string }[];
};

export type ImageSaveResult<T> =
  | {
      ok: true;
      value: T;
      /** 置き換えで要らなくなった画像。応答のあとに R2 から消す */
      removed: ImageRef[];
    }
  | ParticipationError
  | ImageInputError;

type SaveInput = {
  db: D1Database;
  bucket: R2Bucket;
  taskId: string;
  userId: string;
  body: string;
  images: readonly NewImage[];
  keepImageIds: readonly string[];
  now: string;
};

/** いまの状態から失敗の理由を読む。読んだときと状態が合わなかったが、いまは期待した状態に戻っていれば edit_conflict */
async function currentFailure(
  db: D1Database,
  taskId: string,
  userId: string,
  expected: ProgressStatus,
): Promise<ParticipationError> {
  const results = await db.batch([...diagnose(db, taskId, userId)]);
  return failureOrConflict(results, 0, expected);
}

function failureOrConflict(
  results: readonly { results: unknown[] }[],
  at: number,
  expected: ProgressStatus,
): ParticipationError {
  const failure = transitionFailure(results, at);
  // 状態は期待どおりなのに当たらなかった（読んだあとに提出物や進捗が入れ替わった）
  if (failure.error === "invalid_transition" && failure.status === expected) {
    return { error: "edit_conflict" };
  }
  return failure;
}

/**
 * 残す画像と新しい画像を、最後の並び（残す画像を送られた順に、そのあとに新しい画像）にする。
 * 残す画像の ID が、読んだ行に無ければ null
 */
function finalImagesOf(
  own: OwnSubmission,
  keepImageIds: readonly string[],
  added: readonly (NewImage & { id: string })[],
  now: string,
): FinalImage[] | null {
  const kept: FinalImage[] = [];
  for (const id of keepImageIds) {
    const image = own.images.find((candidate) => candidate.id === id);
    if (!image) return null;
    kept.push(image);
  }
  return [
    ...kept,
    ...added.map((image) => ({
      id: image.id,
      contentType: image.contentType,
      byteSize: image.byteSize,
      createdAt: now,
    })),
  ];
}

/** 消した行のうち、残さなかったもの（応答のあとに R2 から消す） */
function removedOf(deleted: readonly unknown[], keepImageIds: readonly string[]): ImageRef[] {
  return toImageRefs(deleted).filter((ref) => !keepImageIds.includes(ref.id));
}

/**
 * 画像つきの判定の依頼（POST。multipart のとき）。参加中の本人の進捗を承認待ちにし、本文と画像を保存する。
 * 残す画像（keepImageIds）は、取り下げたあとの出し直しで、前に添付した画像を残すときに使う
 */
export async function submitWithImages(input: SaveInput): Promise<ImageSaveResult<MyProgress>> {
  const { db, bucket, taskId, userId, body, images, keepImageIds, now } = input;
  const own = await readOwnSubmission(db, taskId, userId);
  if (!own || own.status !== "in_progress") {
    return currentFailure(db, taskId, userId, "in_progress");
  }
  const added = images.map((image) => ({ ...image, id: crypto.randomUUID() }));
  const finalImages = finalImagesOf(own, keepImageIds, added, now);
  // 送られてきた残す画像が、いまの提出物に無い（別のタブで出し直したあとなど）。画面が古いので読み直してもらう
  if (!finalImages) return { error: "edit_conflict" };

  await putImages(bucket, own.progressId, added);
  const placed = added.map((image) => ({ id: image.id, progressId: own.progressId }));
  const target = { progressId: own.progressId, taskId, userId };
  const whileInProgress = premise(target, "in_progress", own.revision);
  const afterSubmit = premise(target, "submitted", own.revision);
  const imageWrites = imageStatements(db, own.progressId, whileInProgress, finalImages);

  let results: { results: unknown[] }[];
  try {
    results = await db.batch([
      ...imageWrites,
      db
        .prepare(
          `UPDATE progress SET status = 'submitted', released_reason = NULL, updated_at = ?
           WHERE id = ? AND ${whileInProgress.sql}
           RETURNING *`,
        )
        .bind(now, own.progressId, ...whileInProgress.binds),
      // INSERT … SELECT に ON CONFLICT を付けるときは、構文の曖昧さを避けるため SELECT に WHERE が要る（ここでは必ずある）
      db
        .prepare(
          `INSERT INTO submissions (progress_id, body, revision, created_at, updated_at)
           SELECT ?, ?, 1, ?, ? WHERE ${afterSubmit.sql}
           ON CONFLICT(progress_id) DO UPDATE SET
             body = excluded.body, revision = submissions.revision + 1, updated_at = excluded.updated_at`,
        )
        .bind(own.progressId, body, now, now, ...afterSubmit.binds),
      ...diagnose(db, taskId, userId),
    ]);
  } catch (error) {
    await cleanUpAfterError(bucket, db, placed);
    throw error;
  }

  const at = imageWrites.length;
  const row = rowsOf(results, at)[0] as ProgressDbRow | undefined;
  if (row) {
    return {
      ok: true,
      value: toMyProgress(row),
      removed: removedOf(rowsOf(results, 0), keepImageIds),
    };
  }
  await deleteImageObjects(bucket, placed);
  return failureOrConflict(results, at + 2, "in_progress");
}

/**
 * 画像つきの修正（PUT。multipart のとき）。承認待ちの本人の提出物の本文と画像を書き換え、版を 1 増やす。
 * revision は、直し始めたときに読んだ版。いまの版と違えば 409 edit_conflict（別のタブで直したあとなど）
 */
export async function editWithImages(
  input: SaveInput & { revision: number },
): Promise<ImageSaveResult<Submission>> {
  const { db, bucket, taskId, userId, body, images, keepImageIds, revision, now } = input;
  const own = await readOwnSubmission(db, taskId, userId);
  if (!own || own.status !== "submitted") {
    return currentFailure(db, taskId, userId, "submitted");
  }
  // 承認待ちでも提出物の行がない（サイトで提出するタスクではない）。JSON の修正と同じく invalid_transition
  if (own.revision === null) return { error: "invalid_transition", status: own.status };
  if (own.revision !== revision) return { error: "edit_conflict" };
  const added = images.map((image) => ({ ...image, id: crypto.randomUUID() }));
  const finalImages = finalImagesOf(own, keepImageIds, added, now);
  // 版は合っているので、読んだ画面にない ID を送ってきている（入力の誤り）
  if (!finalImages) {
    return {
      error: "invalid_input",
      issues: [
        {
          code: "custom",
          path: ["keepImageIds"],
          message: "残す画像が、いまの提出物にありません",
        },
      ],
    };
  }

  await putImages(bucket, own.progressId, added);
  const placed = added.map((image) => ({ id: image.id, progressId: own.progressId }));
  const where = premise({ progressId: own.progressId, taskId, userId }, "submitted", revision);
  const imageWrites = imageStatements(db, own.progressId, where, finalImages);

  let results: { results: unknown[] }[];
  try {
    results = await db.batch([
      ...imageWrites,
      db
        .prepare(
          `UPDATE submissions SET body = ?, revision = revision + 1, updated_at = ?
           WHERE progress_id = ? AND ${where.sql}
           RETURNING body, revision, created_at, updated_at`,
        )
        .bind(body, now, own.progressId, ...where.binds),
      db
        .prepare(
          `SELECT id, content_type, byte_size FROM submission_images WHERE progress_id = ? ORDER BY position`,
        )
        .bind(own.progressId),
      ...diagnose(db, taskId, userId),
    ]);
  } catch (error) {
    await cleanUpAfterError(bucket, db, placed);
    throw error;
  }

  const at = imageWrites.length;
  const row = rowsOf(results, at)[0] as
    | { body: string; revision: number; created_at: string; updated_at: string }
    | undefined;
  if (row) {
    return {
      ok: true,
      value: {
        body: row.body,
        images: (rowsOf(results, at + 1) as SubmissionImageDbRow[]).map(toSubmissionImage),
        revision: row.revision,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      },
      removed: removedOf(rowsOf(results, 0), keepImageIds),
    };
  }
  await deleteImageObjects(bucket, placed);
  return failureOrConflict(results, at + 2, "submitted");
}
