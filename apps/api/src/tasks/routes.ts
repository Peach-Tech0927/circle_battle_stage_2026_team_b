import {
  memberTaskDetailSchema,
  memberTaskListSchema,
  type MyProgress,
  submissionSchema,
} from "@app/shared";
import { and, asc, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { Context } from "hono";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { submissionBodyLimit } from "../body-limit";
import { progress, submissionImages, submissions, tasks } from "../db/schema";
import type { AppEnv } from "../env";
import { limitList } from "../list-limit";
import { displayName, notifyAdminReviewRequested, runAfterResponse } from "../discord/notify";
import {
  adminReleaseSince,
  selectAdminRelease,
  selectAdminReturn,
  selectApprovalReversed,
} from "./admin-release";
import { memberTasksQuery, selectMemberTasks, toMemberTasks } from "./member-tasks";
import { memberQuizFields, selectMemberQuiz } from "./quiz";
import {
  deleteImagesOnLeave,
  deleteSubmissionOnLeave,
  editSubmission,
  join,
  type ParticipationError,
  transition,
  transitionWithBefore,
  writeSubmissionOnSubmit,
} from "./participation";
import { claimReviewNotification } from "./review-notify";
import {
  deleteImageObjectsAfterResponse,
  editWithImages,
  type ImageInputError,
  submitWithImages,
  toImageRefs,
} from "./submission-images";
import { submissionInput } from "./submission-input";

/**
 * 操作に失敗したときの応答。タスクがなければ 404、状態が合わなければ 409。
 * リクエストの途中で本人が無効にされていたら、ログインしていないのと同じ 401（requireUser と同じ形）
 */
export function participationError(c: Context<AppEnv>, result: ParticipationError) {
  const { error, ...detail } = result;
  if (error === "unauthorized") return c.json({ ok: false as const, error }, 401);
  if (error === "not_found") return c.json({ ok: false as const, error }, 404);
  if (error === "own_quiz") return c.json({ ok: false as const, error }, 403);
  return c.json({ ok: false as const, error, ...detail }, 409);
}

/** 画像つきの提出・修正の失敗。入力の誤り（残す画像がない など）は 400、ほかは participationError と同じ */
function imageSaveError(c: Context<AppEnv>, result: ParticipationError | ImageInputError) {
  if (result.error === "invalid_input") {
    return c.json({ ok: false as const, error: result.error, issues: result.issues }, 400);
  }
  return participationError(c, result);
}

/** 本文の 1 項目に結び付けた 400 invalid_input */
function fieldError(c: Context<AppEnv>, path: "body" | "images", message: string) {
  return c.json(
    {
      ok: false as const,
      error: "invalid_input" as const,
      issues: [{ code: "custom", path: [path], message }],
    },
    400,
  );
}

/** requireUser を通ったあとのログイン中の人。型の上では null がありうるので、ここで確かめる */
function userIdOf(c: Context<AppEnv>): string {
  const user = c.var.user;
  if (!user) throw new Error("requireUser を通っていません");
  return user.id;
}

/**
 * 判定依頼が通ったことを、運営向けの Discord チャンネルに送る（#28 の 7 節）。
 * 状態が実際に変わったときだけ呼ぶ。同じ人・同じタスクでは 10 分に 1 回まで（送る権利を取れたときだけ送る。review-notify.ts）。
 * 権利の取得とタスク名の読み取りも含めて応答を返したあとに行うので、
 * どれに失敗しても、判定依頼は成功のまま（失敗は runAfterResponse がログに残す）
 */
function notifyReviewRequested(c: Context<AppEnv>, myProgress: MyProgress, now: Date) {
  const user = c.var.user;
  // 送り先がなければ、タスク名も読まない
  if (!user || !c.env.DISCORD_ADMIN_WEBHOOK_URL) return;
  const origin = new URL(c.req.url).origin;
  runAfterResponse(
    c,
    (async () => {
      const claimed = await claimReviewNotification(
        c.env.DB,
        { progressId: myProgress.id, taskId: myProgress.taskId, userId: user.id },
        now,
      );
      if (!claimed) return;
      const [task] = await drizzle(c.env.DB)
        .select({ title: tasks.title })
        .from(tasks)
        .where(eq(tasks.id, myProgress.taskId))
        .limit(1);
      if (!task) return;
      await notifyAdminReviewRequested(c.env.DISCORD_ADMIN_WEBHOOK_URL, {
        name: displayName(user.name, user.githubUsername),
        taskTitle: task.title,
        origin,
      });
    })(),
  );
}

export const taskRoutes = new Hono<AppEnv>()
  // 一覧・詳細・参加の操作のすべてで、ログインを必須にする
  .use(requireUser)

  // タスク一覧。新しい順に上限（LIST_LIMIT）件まで
  .get("/", async (c) => {
    const rows = await selectMemberTasks(drizzle(c.env.DB), userIdOf(c), new Date().toISOString());

    const response = memberTaskListSchema.parse(limitList(rows));
    return c.json(response, 200);
  })

  // タスク詳細。運営に外された参加・差し戻し・承認の取り消しの知らせ（adminRelease・adminReturn・approvalReversedAt）と
  // 提出物（submission、#75）は、ログイン中の本人のこのタスクの分だけを読む（#65・#78）。
  // ほかの人の提出物を返すパスは、メンバー向けには作らない
  .get("/:taskId", async (c) => {
    const taskId = c.req.param("taskId");
    const userId = userIdOf(c);
    const now = new Date().toISOString();
    const db = drizzle(c.env.DB);
    // 同じ batch（1 つのトランザクション）で読み、あいだに非承認や参加し直しが入って、食い違った組を返さないようにする
    const [
      taskRows,
      [adminRelease],
      [adminReturn],
      [approvalReversed],
      [submission],
      images,
      [quizRow],
    ] = await db.batch([
      memberTasksQuery(db, userId, taskId),
      selectAdminRelease(db, userId, taskId, adminReleaseSince(now)),
      selectAdminReturn(db, userId, taskId),
      selectApprovalReversed(db, userId, taskId),
      // 本人の外れていない進捗の提出物。外れていない進捗は 1 タスクに多くても 1 行なので、提出物も多くても 1 行
      db
        .select({
          body: submissions.body,
          revision: submissions.revision,
          createdAt: submissions.createdAt,
          updatedAt: submissions.updatedAt,
        })
        .from(submissions)
        .innerJoin(progress, eq(progress.id, submissions.progressId))
        .where(
          and(
            eq(progress.taskId, taskId),
            eq(progress.userId, userId),
            ne(progress.status, "released"),
          ),
        )
        .limit(1),
      // その提出物に添付した画像（#75）。並びの順に
      db
        .select({
          id: submissionImages.id,
          contentType: submissionImages.contentType,
          byteSize: submissionImages.byteSize,
        })
        .from(submissionImages)
        .innerJoin(progress, eq(progress.id, submissionImages.progressId))
        .where(
          and(
            eq(progress.taskId, taskId),
            eq(progress.userId, userId),
            ne(progress.status, "released"),
          ),
        )
        .orderBy(asc(submissionImages.position)),
      // クイズ（#75）。問題は本人が参加中のときだけ配り、作成者は「本人が作ったか」の真偽値だけにする（memberQuizFields）
      selectMemberQuiz(db, userId, taskId),
    ]);
    const [task] = toMemberTasks(taskRows, now);

    if (!task) {
      return c.json({ ok: false, error: "not_found" }, 404);
    }

    const response = memberTaskDetailSchema.parse({
      ...task,
      adminRelease: adminRelease ?? null,
      adminReturn: adminReturn ?? null,
      approvalReversedAt: approvalReversed?.reversedAt ?? null,
      submission: submission ? { ...submission, images } : null,
      ...memberQuizFields(task, quizRow),
    });
    return c.json(response, 200);
  })

  // 参加する（やります / 挑戦する）。201 と自分の進捗（in_progress）を返す
  .post("/:taskId/participation", async (c) => {
    const result = await join(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      new Date().toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
    return c.json(result.progress, 201);
  })

  // 辞退する。参加中・承認待ちから外れる。外れた行は履歴として残す。
  // 提出物（#75）は同じ batch で、外す UPDATE の前に同じ条件で消す（辞退できなかったときは消えない）。
  // 添付した画像の行も同じ条件で先に消し、辞退できたら、消した行の分だけ応答のあとに R2 から消す
  .delete("/:taskId/participation", async (c) => {
    const taskId = c.req.param("taskId");
    const userId = userIdOf(c);
    const { result, before } = await transitionWithBefore(
      c.env.DB,
      taskId,
      userId,
      ["in_progress", "submitted"],
      { status: "released", releasedReason: "member" },
      new Date().toISOString(),
      [
        deleteImagesOnLeave(c.env.DB, taskId, userId),
        deleteSubmissionOnLeave(c.env.DB, taskId, userId),
      ],
    );
    if (!("ok" in result)) return participationError(c, result);
    deleteImageObjectsAfterResponse(c, toImageRefs(before[0] ?? []));
    return c.json(result.progress, 200);
  })

  // 判定をお願いする。本文は任意で、タスクの提出のしかた（#75）で扱いが変わる。
  // discord は根拠を Discord で出すので本文なし（か {}）。site は body が必須で、同じ batch で提出物を保存する。
  // site は multipart/form-data で画像も送れる（PR 2。submission-input.ts）。JSON のときは、添付してある画像を変えない。
  // 方式は作成後に変わらないので、書き込みの前に読んで本文を確かめてよい（読んだあとに方式が変わることはない）
  .post(
    "/:taskId/participation/submission",
    submissionBodyLimit,
    submissionInput("submit"),
    async (c) => {
      const taskId = c.req.param("taskId");
      const userId = userIdOf(c);
      const { body, images, keepImageIds } = c.req.valid("form");
      const now = new Date();
      const [task] = await drizzle(c.env.DB)
        .select({ submissionMethod: tasks.submissionMethod })
        .from(tasks)
        .where(eq(tasks.id, taskId))
        .limit(1);
      if (!task) return c.json({ ok: false as const, error: "not_found" as const }, 404);
      // クイズ（#75）は、答えるとサーバーが判定するので、判定の依頼はできない
      if (task.submissionMethod === "quiz") {
        return c.json({ ok: false as const, error: "invalid_method" as const }, 409);
      }

      const site = task.submissionMethod === "site";
      if (!site && body !== undefined) {
        return fieldError(c, "body", "このタスクは Discord で提出するので、内容は送れません");
      }
      if (!site && (images.length > 0 || (keepImageIds ?? []).length > 0)) {
        return fieldError(c, "images", "このタスクは Discord で提出するので、画像は送れません");
      }
      if (site && body === undefined) {
        return fieldError(c, "body", "提出する内容を入力してください");
      }

      // 画像つき（multipart）。画像の行・状態・本文を 1 回の batch で書く（submission-images.ts）
      if (site && body !== undefined && keepImageIds !== undefined) {
        const saved = await submitWithImages({
          db: c.env.DB,
          bucket: c.env.SUBMISSION_IMAGES,
          taskId,
          userId,
          body,
          images,
          keepImageIds,
          now: now.toISOString(),
        });
        if (!("ok" in saved)) return imageSaveError(c, saved);
        deleteImageObjectsAfterResponse(c, saved.removed);
        notifyReviewRequested(c, saved.value, now);
        return c.json(saved.value, 200);
      }

      const result = await transition(
        c.env.DB,
        taskId,
        userId,
        ["in_progress"],
        { status: "submitted", releasedReason: null },
        now.toISOString(),
        // 提出物を先に、状態の変更をあとに書く。成功したかどうかは、状態の UPDATE が返した行で決める
        site && body !== undefined
          ? [writeSubmissionOnSubmit(c.env.DB, taskId, userId, body, now.toISOString())]
          : [],
      );
      if (!("ok" in result)) return participationError(c, result);
      notifyReviewRequested(c, result.progress, now);
      return c.json(result.progress, 200);
    },
  )

  // 承認待ちのあいだに、提出した内容を直す（#75）。版を 1 増やす。運営向けの Discord 通知は送らない。
  // multipart/form-data なら画像も差し替えられる（残す画像の ID と、直し始めたときに読んだ版を送る。版が違えば 409 edit_conflict）。
  // JSON のときは、添付してある画像を変えない
  .put(
    "/:taskId/participation/submission",
    submissionBodyLimit,
    submissionInput("edit"),
    async (c) => {
      const taskId = c.req.param("taskId");
      const userId = userIdOf(c);
      const { body, images, keepImageIds, revision } = c.req.valid("form");
      const now = new Date().toISOString();
      // submissionInput("edit") は body を必ず返す。型の上で外すために確かめる
      if (body === undefined) return fieldError(c, "body", "提出する内容を入力してください");

      if (keepImageIds !== undefined && revision !== undefined) {
        const saved = await editWithImages({
          db: c.env.DB,
          bucket: c.env.SUBMISSION_IMAGES,
          taskId,
          userId,
          body,
          images,
          keepImageIds,
          revision,
          now,
        });
        if (!("ok" in saved)) return imageSaveError(c, saved);
        deleteImageObjectsAfterResponse(c, saved.removed);
        return c.json(submissionSchema.parse(saved.value), 200);
      }

      const result = await editSubmission(c.env.DB, taskId, userId, body, now);
      if (!("ok" in result)) return participationError(c, result);
      return c.json(submissionSchema.parse(result.submission), 200);
    },
  )

  // 判定の依頼を取り下げる
  .delete("/:taskId/participation/submission", async (c) => {
    const result = await transition(
      c.env.DB,
      c.req.param("taskId"),
      userIdOf(c),
      ["submitted"],
      { status: "in_progress", releasedReason: null },
      new Date().toISOString(),
    );
    if (!("ok" in result)) return participationError(c, result);
    return c.json(result.progress, 200);
  });
