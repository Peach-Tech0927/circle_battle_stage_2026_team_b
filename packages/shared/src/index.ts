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
export const taskTypeSchema = z.enum(
  TASK_TYPES,
  "種類は growth・contribution・real のいずれかです",
);
export type TaskType = z.infer<typeof taskTypeSchema>;

/** 作成画面・作成 API で選べる種類。real は判定方法が決まるまで作らない */
export const CREATABLE_TASK_TYPES = ["growth", "contribution"] as const;
export const creatableTaskTypeSchema = z.enum(
  CREATABLE_TASK_TYPES,
  "種類は成長タスクか貢献タスクを選んでください",
);
export type CreatableTaskType = z.infer<typeof creatableTaskTypeSchema>;

/** 画面に出す種類の名前 */
export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  growth: "成長タスク",
  contribution: "貢献タスク",
  real: "リアルタスク",
};

/** 成長タスクに定員・締め切りを入れようとしたときの、項目ごとのエラー（zod の issue と同じ形） */
export type GrowthLimitIssue = {
  code: "custom";
  path: ["capacity" | "closesAt"];
  message: string;
};

/**
 * 成長タスクは常時解放なので、定員と締め切りを持たせない（DB の CHECK tasks_growth_unlimited と同じ決まり）。
 * 作成のスキーマと、DB に保存された種類を見る編集 API の両方で使うため、関数にしている。
 * 未指定（undefined）は、ほかのエラーで断られるので、ここでは数えない
 */
export function growthLimitIssues(input: { capacity?: unknown; closesAt?: unknown }) {
  const issues: GrowthLimitIssue[] = [];
  if (input.capacity !== null && input.capacity !== undefined) {
    issues.push({
      code: "custom",
      path: ["capacity"],
      message: "成長タスクには定員を設定できません",
    });
  }
  if (input.closesAt !== null && input.closesAt !== undefined) {
    issues.push({
      code: "custom",
      path: ["closesAt"],
      message: "成長タスクには締め切りを設定できません",
    });
  }
  return issues;
}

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

export const progressStatusSchema = z.enum(PROGRESS_STATUSES);
export type ProgressStatus = z.infer<typeof progressStatusSchema>;

/**
 * 新しく参加できない理由。manual は運営が手動で終了した、deadline_passed は締め切りを過ぎた、
 * capacity_reached は定員に達した。当てはまるものをすべて返す
 */
export const CLOSED_REASONS = ["manual", "deadline_passed", "capacity_reached"] as const;
export type ClosedReason = (typeof CLOSED_REASONS)[number];

/** 参加・判定依頼・取り下げの API が返す、自分の進捗 */
export const myProgressSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  status: progressStatusSchema,
  /** 外れた理由。released のときだけ入る */
  releasedReason: z.enum(PROGRESS_RELEASED_REASONS).nullable(),
  /** 参加した日時（ISO 8601, UTC、ミリ秒付き） */
  createdAt: z.string(),
  /** 状態が最後に変わった日時（ISO 8601, UTC、ミリ秒付き） */
  updatedAt: z.string(),
});
export type MyProgress = z.infer<typeof myProgressSchema>;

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
  type: taskTypeSchema,
});

/** 一覧APIは、タスクの配列を返す */
export const taskListSchema = z.array(taskSchema);

export type Task = z.infer<typeof taskSchema>;

export type TaskList = z.infer<typeof taskListSchema>;

/**
 * 作成・編集で共通の入力項目。
 * refine を付けたオブジェクトには omit や pick を使えないので、refine なしの土台として分けている
 */
const taskFieldsSchema = z.strictObject({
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

/** タスク作成APIで受け取るデータ。種類は作成時にだけ決める */
export const createTaskSchema = taskFieldsSchema
  .extend({ type: creatableTaskTypeSchema })
  .superRefine((value, ctx) => {
    if (value.type !== "growth") return;
    for (const issue of growthLimitIssues(value)) ctx.addIssue(issue);
  });

/**
 * タスク編集APIで受け取るデータ。種類は作成後に変えられないので type を含めない（送られてきたら断る）。
 * 成長タスクに定員・締め切りを入れられないことは、DB に保存された種類を見て API で確かめる
 */
export const updateTaskSchema = taskFieldsSchema;

/** スキーマからTypeScriptの型も作る */
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;
