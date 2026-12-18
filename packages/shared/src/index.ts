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
export const taskStatusSchema = z.enum(TASK_STATUSES, "状態は open か closed を指定してください");
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/**
 * タスクの種類。growth は成長、contribution は貢献、real はリアル（値だけ定義し、作成画面では選べない）。
 * 増やすときはここを変更し、pnpm db:generate を実行する
 */
export const TASK_TYPES = ["growth", "contribution", "real"] as const;

/** 進捗の状態。増やすときはここを変更し、pnpm db:generate を実行する */
export const PROGRESS_STATUSES = ["in_progress", "submitted", "completed", "released"] as const;
/** 参加を外れた理由。member は本人の辞退、admin は運営の非承認 */
export const PROGRESS_RELEASED_REASONS = ["member", "admin"] as const;

/**
 * ポイントの台帳に行を足した理由。task はタスク完了、reversal は承認の取り消し、
 * adjustment は運営による修正（値だけ定義し、初期は使わない）。
 * 増やすときはここを変更し、pnpm db:generate を実行する
 */
export const POINT_ENTRY_REASONS = ["task", "reversal", "adjustment"] as const;

/** APIで返すタスク1件のデータ */
export const taskSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  rewardPoints: z.number().int(),
  createdBy: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  status: taskStatusSchema,
  capacity: z.number().int().nullable(),
  closesAt: z.string().nullable(),
});

/** 一覧APIは、タスクの配列を返す */
export const taskListSchema = z.array(taskSchema);

export type Task = z.infer<typeof taskSchema>;

export type TaskList = z.infer<typeof taskListSchema>;

/** タスク作成APIで受け取るデータ */
export const createTaskSchema = z.strictObject({
  title: z
    .string("タイトルを入力してください")
    .trim()
    .min(1, "タイトルを入力してください")
    .max(50, "タイトルは50文字以内にしてください")
    .refine((value) => !value.includes("\u0000"), "タイトルに使えない文字が含まれています"),

  description: z
    .string("説明を入力してください")
    .trim()
    .min(1, "説明を入力してください")
    .max(3000, "説明は3000文字以内にしてください")
    .refine((value) => !value.includes("\u0000"), "説明に使えない文字が含まれています"),

  rewardPoints: z
    .number("ポイントは数値で入力してください")
    .int("ポイントは整数で入力してください")
    .min(1, "ポイントは1以上にしてください")
    .max(10000, "ポイントは10000以下にしてください"),

  status: taskStatusSchema,

  capacity: z
    .number("定員は数値か null で指定してください")
    .int("定員は整数で入力してください")
    .min(1, "定員は1人以上にしてください")
    .max(500, "定員は500人以下にしてください")
    .nullable(),

  closesAt: z.iso
    .datetime({
      precision: 3,
      error: "締め切り日時の形式が正しくありません",
    })
    .nullable(),
});

/** 今回の仕様では、編集時も作成時と同じ入力項目を受け取る */
export const updateTaskSchema = createTaskSchema;

/** スキーマからTypeScriptの型も作る */
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
