import { and, eq, inArray, ne, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import { progress, submissionImages } from "../db/schema";
import type { AppEnv } from "../env";
import { imageKey } from "./submission-images";

// 提出物に添付した画像の読み出し（#75 の PR 2）。GET /api/submission-images/:imageId。
// バケットは公開しないので、画像は必ずここを通す。taskRoutes の外に置くので、requireUser をここで付ける。
// 読めるのは次のどちらかだけ。ほかは、画像があるかどうかも分からないよう 404 にする。
//   - 本人で、その進捗が外れていない（参加中・承認待ち・完了）
//   - 運営（本人以外）で、その進捗が承認待ちか完了（取り下げて参加中に戻った提出物は、提出物の詳細の API と同じく見せない）

export const submissionImageRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/:imageId", async (c) => {
    const user = c.var.user;
    if (!user) return c.json({ ok: false as const, error: "unauthorized" as const }, 401);
    const imageId = c.req.param("imageId");

    // 運営かどうかは、loadUser がこのリクエストで DB から読んだ値で見る
    const readable = user.isAdmin
      ? or(
          and(eq(progress.userId, user.id), ne(progress.status, "released")),
          and(ne(progress.userId, user.id), inArray(progress.status, ["submitted", "completed"])),
        )
      : and(eq(progress.userId, user.id), ne(progress.status, "released"));
    const [row] = await drizzle(c.env.DB)
      .select({
        id: submissionImages.id,
        progressId: submissionImages.progressId,
        contentType: submissionImages.contentType,
      })
      .from(submissionImages)
      .innerJoin(progress, eq(progress.id, submissionImages.progressId))
      .where(and(eq(submissionImages.id, imageId), readable))
      .limit(1);
    if (!row) return c.json({ ok: false as const, error: "not_found" as const }, 404);

    const object = await c.env.SUBMISSION_IMAGES.get(imageKey(row.progressId, row.id));
    // 行はあるのに中身がない（置くのに失敗した・消えた）。読めないので、ないものとして扱う
    if (!object) return c.json({ ok: false as const, error: "not_found" as const }, 404);

    return c.body(object.body as unknown as ReadableStream, 200, {
      // 保存したときに先頭のバイトで見分けた種類。ブラウザに中身から推測させない
      "Content-Type": row.contentType,
      "Content-Length": String(object.size),
      "X-Content-Type-Options": "nosniff",
      // 本人と運営だけが読めるものなので、共有のキャッシュにもブラウザのキャッシュにも残さない
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'",
    });
  });
