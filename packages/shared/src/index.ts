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

/** 画面に渡してよいユーザー情報 */
export const userSchema = z.object({
  id: z.string(),
  /** GitHub のユーザー名（github.com/◯◯ の部分） */
  githubUsername: z.string(),
  /** GitHub のプロフィールの表示名（Name 欄）。設定していない人は null */
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** 運営かどうか */
  isAdmin: z.boolean(),
});

/** GET /api/auth/me の応答。未ログインなら user は null */
export const meResponseSchema = z.object({ user: userSchema.nullable() });

export type User = z.infer<typeof userSchema>;
export type MeResponse = z.infer<typeof meResponseSchema>;

/** タスクの状態。増やすときはここを変更し、pnpm db:generate を実行する */
export const TASK_STATUSES = ["open", "closed"] as const;
export const taskStatusSchema = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof taskStatusSchema>;
