import { adminQuizSchema, quizEditBodySchema } from "@app/shared";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { jsonBodyLimit } from "../body-limit";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";
import { readAdminQuiz, replaceQuiz } from "./quiz-edit";

// クイズの問題の編集（#75 の PR 4）。index.ts の adminRoutes で、adminTaskRoutes と同じ /api/admin/tasks の下につなぐ。
// /api/admin/* には requireAdmin が先にかかっているので、ここでは権限を確かめない。
// 書き込みの SQL は quiz-edit.ts にある

export const adminQuizRoutes = new Hono<AppEnv>()

  // クイズの問題を正解つきで読む。タスクがない・方式がクイズでないときは 404
  .get("/:taskId/quiz", async (c) => {
    const quiz = await readAdminQuiz(drizzle(c.env.DB), c.req.param("taskId"));
    if (!quiz) return c.json({ ok: false as const, error: "not_found" as const }, 404);
    return c.json(adminQuizSchema.parse(quiz), 200);
  })

  // クイズの問題を置き換える。本文 { revision, questions }。revision が読んだときの版のままなら全体を置き換えて版を 1 進め、
  // 違えば 409 edit_conflict（ほかの運営が先に編集した）。挑戦中のメンバーの、古い版での回答は 409 quiz_changed になる
  .put("/:taskId/quiz", jsonBodyLimit, jsonInput(quizEditBodySchema), async (c) => {
    const { revision, questions } = c.req.valid("json");
    const result = await replaceQuiz(drizzle(c.env.DB), {
      taskId: c.req.param("taskId"),
      revision,
      questions,
      now: new Date().toISOString(),
    });
    if (result.ok) return c.json(adminQuizSchema.parse(result.quiz), 200);
    if (result.error === "not_found") {
      return c.json({ ok: false as const, error: "not_found" as const }, 404);
    }
    // 何も変えていない。最新の問題を読み直してから直してもらう
    return c.json({ ok: false as const, error: "edit_conflict" as const }, 409);
  });
