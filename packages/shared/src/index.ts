import { z } from "zod";

/**
 * 画面に出すアプリ名。変えるときはここだけ直す。
 * （Cloudflare 側のリソース名やパッケージ名には使っていない）
 */
export const APP_NAME = "PeachTech App";

/** GET / POST /api/health の応答。画面・API・DB がつながっているかの確認用 */
export const healthResponseSchema = z.object({
  ok: z.literal(true),
  /** これまでに確認した回数（POST のたびに D1 に 1 行記録している） */
  count: z.number().int().nonnegative(),
  /** 今回の確認時刻（ISO 8601, UTC） */
  checkedAt: z.string(),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
