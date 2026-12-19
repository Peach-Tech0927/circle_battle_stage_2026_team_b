import { quizAnswerBodySchema, quizAnswerIssues, quizAnswerResponseSchema } from "@app/shared";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { jsonBodyLimit } from "../body-limit";
import { displayName, notifyMemberApproved, runAfterResponse } from "../discord/notify";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";
import { readQuiz, recordQuizAnswer } from "./quiz";
import { participationError } from "./routes";

// クイズの回答（#75 の PR 3）。index.ts で taskRoutes と同じ /api/tasks の下につなぐ。
// taskRoutes の requireUser はこのルーターには効かないので、ここでも先頭に付ける

export const quizRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // クイズに答える。本文 { revision, answers }。全問正解なら完了にしてポイントを付け、承認と同じ通知を出す。
  // 応答は { passed, correctCount, questionCount, progress }。どの問題を間違えたかは返さない。再挑戦に制限はない（書き込みのレート制限だけ）
  .post(
    "/:taskId/participation/quiz-answers",
    jsonBodyLimit,
    jsonInput(quizAnswerBodySchema),
    async (c) => {
      const user = c.var.user;
      if (!user) return c.json({ ok: false as const, error: "unauthorized" as const }, 401);
      const taskId = c.req.param("taskId");
      const { revision, answers } = c.req.valid("json");
      const db = drizzle(c.env.DB);

      // 0. クイズを読み、読んだ版と送られた版を比べる。採点は読んだ内容で行う
      const read = await readQuiz(db, taskId);
      if (!read) return c.json({ ok: false as const, error: "not_found" as const }, 404);
      if (read.submissionMethod !== "quiz" || !read.quiz) {
        return c.json({ ok: false as const, error: "invalid_method" as const }, 409);
      }
      // 版の違いを、答えの数・範囲より先に見る（古い問題に答えた画面には、読み直してもらうほかないため）
      if (read.quiz.revision !== revision) {
        return c.json({ ok: false as const, error: "quiz_changed" as const }, 409);
      }
      const issues = quizAnswerIssues(read.quiz.questions, answers);
      if (issues.length > 0) {
        return c.json({ ok: false as const, error: "invalid_input" as const, issues }, 400);
      }

      const result = await recordQuizAnswer(db, {
        taskId,
        userId: user.id,
        quiz: read.quiz,
        answers,
        now: new Date().toISOString(),
      });
      if (!("ok" in result)) return participationError(c, result);

      if (result.grant) {
        // メンバー向けの Discord 通知（運営の承認と同じ文）。この要求の付与が入ったときだけ、応答を返したあとに送る
        runAfterResponse(
          c,
          notifyMemberApproved(c.env.DISCORD_MEMBER_WEBHOOK_URL, {
            name: displayName(user.name, user.githubUsername),
            taskTitle: result.grant.taskTitle,
            points: result.grant.points,
          }),
        );
      }
      return c.json(
        quizAnswerResponseSchema.parse({
          passed: result.passed,
          correctCount: result.correctCount,
          questionCount: result.questionCount,
          progress: result.progress,
        }),
        200,
      );
    },
  );
