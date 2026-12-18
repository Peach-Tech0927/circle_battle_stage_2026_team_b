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
 * ほかの人に見せてよいユーザー情報。運営かどうか（isAdmin）は含めない（#28 の 6 節）。タスクの作成者にも使う。
 * userSchema から pick せず別に書くのは、userSchema に項目が増えてもここへ自動で混ざらないようにするため
 */
export const publicUserSchema = z.object({
  id: z.string(),
  githubUsername: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
});
export type PublicUser = z.infer<typeof publicUserSchema>;

/** 募集の状態の理由の zod スキーマ。値の一覧は CLOSED_REASONS */
export const closedReasonSchema = z.enum(CLOSED_REASONS);

/**
 * メンバー向けの一覧・詳細（GET /api/tasks、GET /api/tasks/:taskId）が返すタスク 1 件。
 * 運営の作成・編集 API は taskSchema の形のまま返すので、別のスキーマにしている
 */
export const memberTaskSchema = taskSchema.extend({
  /** 外れた人（released）を除く参加者の数。参加中・承認待ち・完了の合計で、定員もこれで数える */
  participantCount: z.number().int().nonnegative(),
  /** closedReasons が空なら open、1 件以上なら closed */
  recruitmentStatus: z.enum(["open", "closed"]),
  closedReasons: z.array(closedReasonSchema),
  /**
   * 本人の外れていない進捗（参加中・承認待ち・完了）。参加していない・外れたあとなら null。
   * 形は参加の API が返すものと同じだが、一覧・詳細では released の行を返さない
   */
  myProgress: myProgressSchema
    .extend({ status: z.enum(["in_progress", "submitted", "completed"]) })
    .nullable(),
  /** 作成者。作成者が削除されていれば null */
  creator: publicUserSchema.nullable(),
});
export const memberTaskListSchema = z.array(memberTaskSchema);
export type MemberTask = z.infer<typeof memberTaskSchema>;
export type MemberTaskList = z.infer<typeof memberTaskListSchema>;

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

// ---- ポイントの台帳を読む API（ランキング・急上昇・タイムライン・マイページ・ユーザーのページ） ----

/** 1 ページの件数。タイムラインと獲得履歴で共通 */
export const POINT_PAGE_SIZE = 30;

/**
 * 続きを取るためのカーソル。最後に受け取った行の created_at と id を `_` でつないだもの。
 * 画面は中身を解釈せず、応答の nextCursor をそのまま次のリクエストに渡す
 */
export const pointCursorSchema = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z_[0-9A-Za-z-]{1,64}$/,
    "カーソルが正しくありません",
  )
  // 形が合っていても 2026-02-30 のような実在しない日時は断る。Date に直して同じ文字列に戻るかで確かめる
  .refine((value) => {
    const createdAt = value.slice(0, value.indexOf("_"));
    const time = Date.parse(createdAt);
    return !Number.isNaN(time) && new Date(time).toISOString() === createdAt;
  }, "カーソルが正しくありません");

/** 続きを取る API のクエリ。cursor を省くと最初のページ */
export const pointPageQuerySchema = z.object({ cursor: pointCursorSchema.optional() });

/** ランキングの期間。week は今週（日本時間の月曜 0:00 から）、total は累計 */
export const RANKING_PERIODS = ["week", "total"] as const;
export const rankingQuerySchema = z.object({
  period: z.enum(RANKING_PERIODS, "期間は week か total を指定してください"),
});
export type RankingPeriod = (typeof RANKING_PERIODS)[number];

/** 週の境界（UTC の ISO 8601）。今週は weekStart 以上 nextWeekStart 未満 */
const weekBoundsSchema = z.object({ weekStart: z.string(), nextWeekStart: z.string() });

/** GET /api/ranking の応答。合計が 1 以上の人だけを、合計の多い順に並べる */
export const rankingResponseSchema = weekBoundsSchema.extend({
  period: z.enum(RANKING_PERIODS),
  entries: z.array(
    z.object({
      /** 同点は同じ順位で、次の順位は飛ばす（1, 1, 3） */
      rank: z.number().int().positive(),
      user: publicUserSchema,
      points: z.number().int(),
    }),
  ),
  /** ログイン中の本人。合計が 0 以下なら rank は null（画面では「—」） */
  me: z.object({ rank: z.number().int().positive().nullable(), points: z.number().int() }),
});
export type RankingResponse = z.infer<typeof rankingResponseSchema>;

/** GET /api/ranking/rising の応答。今週の合計 − 先週の合計 が大きい順に 3 人まで */
export const risingResponseSchema = weekBoundsSchema.extend({
  entries: z.array(
    z.object({
      user: publicUserSchema,
      /** 今週の合計 − 先週の合計 */
      gain: z.number().int(),
      weekPoints: z.number().int(),
      lastWeekPoints: z.number().int(),
    }),
  ),
});
export type RisingResponse = z.infer<typeof risingResponseSchema>;

/** タイムラインの 1 行。有効な獲得（取り消されていない、タスク完了の付与）だけ */
export const timelineItemSchema = z.object({
  /** 台帳の行の ID */
  id: z.string(),
  user: publicUserSchema,
  /** 付与した時点のタスク名 */
  taskTitle: z.string(),
  points: z.number().int(),
  /** 付与した日時（ISO 8601, UTC） */
  createdAt: z.string(),
});

/** GET /api/timeline の応答。新しい順。nextCursor が null なら続きはない */
export const timelineResponseSchema = z.object({
  items: z.array(timelineItemSchema),
  nextCursor: z.string().nullable(),
});
export type TimelineItem = z.infer<typeof timelineItemSchema>;
export type TimelineResponse = z.infer<typeof timelineResponseSchema>;

/** 合計ポイントと順位。順位は合計が 0 以下なら null */
const pointStandingSchema = z.object({
  totalPoints: z.number().int(),
  weekPoints: z.number().int(),
  totalRank: z.number().int().positive().nullable(),
  weekRank: z.number().int().positive().nullable(),
});

/** ほかの人に見せる獲得履歴の 1 行。有効な獲得だけで、取り消しの記録は含めない */
export const publicHistoryItemSchema = z.object({
  id: z.string(),
  taskTitle: z.string(),
  points: z.number().int(),
  createdAt: z.string(),
});

/**
 * 本人に見せる獲得履歴の 1 行。付与・取り消し・運営の修正のすべて。
 * reason が task で reversed が true なら、あとで取り消された付与。
 * reason が reversal の行は、reversesEntryId が取り消した付与の行を指す
 */
export const myHistoryItemSchema = publicHistoryItemSchema.extend({
  reason: z.enum(POINT_ENTRY_REASONS),
  reversed: z.boolean(),
  reversesEntryId: z.string().nullable(),
});

/** 取り組み中のタスク（参加中・承認待ち）の 1 件 */
export const activeTaskSchema = z.object({
  progressId: z.string(),
  status: z.enum(["in_progress", "submitted"]),
  /** 参加した日時 */
  joinedAt: z.string(),
  task: z.object({
    id: z.string(),
    title: z.string(),
    type: taskTypeSchema,
    rewardPoints: z.number().int(),
    status: taskStatusSchema,
  }),
});

/** GET /api/me/history の応答（マイページの獲得履歴の続き） */
export const myHistoryResponseSchema = z.object({
  items: z.array(myHistoryItemSchema),
  nextCursor: z.string().nullable(),
});

/** GET /api/me/summary の応答。履歴は最初のページだけで、続きは /api/me/history で取る */
export const mySummaryResponseSchema = pointStandingSchema.extend({
  user: userSchema,
  activeTasks: z.array(activeTaskSchema),
  history: myHistoryResponseSchema,
});

/** GET /api/users/:userId/history の応答（ほかの人の獲得履歴の続き） */
export const userHistoryResponseSchema = z.object({
  items: z.array(publicHistoryItemSchema),
  nextCursor: z.string().nullable(),
});

/**
 * GET /api/users/:userId の応答。#28 の 6 節で決めた項目だけを返し、
 * 取り組み中のタスク・取り消しの記録・運営かどうかは含めない
 */
export const userProfileResponseSchema = pointStandingSchema.extend({
  user: publicUserSchema,
  history: userHistoryResponseSchema,
});

export type PublicHistoryItem = z.infer<typeof publicHistoryItemSchema>;
export type MyHistoryItem = z.infer<typeof myHistoryItemSchema>;
export type ActiveTask = z.infer<typeof activeTaskSchema>;
export type MyHistoryResponse = z.infer<typeof myHistoryResponseSchema>;
export type MySummaryResponse = z.infer<typeof mySummaryResponseSchema>;
export type UserHistoryResponse = z.infer<typeof userHistoryResponseSchema>;
export type UserProfileResponse = z.infer<typeof userProfileResponseSchema>;

// ---- 運営の承認・非承認・承認の取り消し（/api/admin） ----

/** 承認待ちの一覧などで出す、タスクの要点 */
const adminTaskSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  type: taskTypeSchema,
  /** いまの配点。承認するとこの点数が付く */
  rewardPoints: z.number().int(),
});

/** 承認待ち（submitted）の参加 1 件 */
export const adminSubmissionSchema = z.object({
  progressId: z.string(),
  user: publicUserSchema,
  task: adminTaskSummarySchema,
  /** 参加した日時（ISO 8601, UTC） */
  joinedAt: z.string(),
  /**
   * 判定を依頼した日時（ISO 8601, UTC）。progress.updated_at の値で、
   * 承認を取り消されて承認待ちに戻った参加では、取り消した日時になる
   */
  submittedAt: z.string(),
});

/** GET /api/admin/submissions の応答。判定の依頼が古い順 */
export const adminSubmissionsResponseSchema = z.object({
  items: z.array(adminSubmissionSchema),
});

/** 有効な付与（取り消されていない、タスク完了の付与）の行。承認の取り消しには entryId を使う */
const adminGrantSchema = z.object({
  entryId: z.string(),
  points: z.number().int(),
  /** 承認した日時（ISO 8601, UTC） */
  createdAt: z.string(),
});

/** タスクの参加者 1 人。外れた人（released）は含めない */
export const adminParticipantSchema = z.object({
  progressId: z.string(),
  status: z.enum(["in_progress", "submitted", "completed"]),
  user: publicUserSchema,
  joinedAt: z.string(),
  /** 最後に状態が変わった日時 */
  updatedAt: z.string(),
  /** completed のときだけ、有効な付与の行。ほかの状態では null */
  grant: adminGrantSchema.nullable(),
});

/** GET /api/admin/tasks/:taskId/participants の応答。参加した順 */
export const adminParticipantsResponseSchema = z.object({
  task: adminTaskSummarySchema.extend({ status: taskStatusSchema }),
  participants: z.array(adminParticipantSchema),
});

/** 最近の承認 1 件（有効な付与の行）。取り消されたものは含めない */
export const adminRecentGrantSchema = adminGrantSchema.extend({
  progressId: z.string(),
  taskId: z.string(),
  /** 付与した時点のタスク名 */
  taskTitle: z.string(),
  user: publicUserSchema,
});

/** 最近の承認の件数 */
export const ADMIN_RECENT_GRANTS_LIMIT = 20;

/** GET /api/admin/recent-grants の応答。新しい順に ADMIN_RECENT_GRANTS_LIMIT 件まで */
export const adminRecentGrantsResponseSchema = z.object({
  items: z.array(adminRecentGrantSchema),
});

/** 承認・取り消しで台帳に足した行 */
const adminPointEntrySchema = z.object({
  id: z.string(),
  userId: z.string(),
  points: z.number().int(),
  taskTitle: z.string(),
  createdAt: z.string(),
});

/** POST /api/admin/progress/:progressId/approve の応答 */
export const adminApproveResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.literal("completed"),
  /** 足した付与の行 */
  entry: adminPointEntrySchema,
});

/** POST /api/admin/progress/:progressId/reject の応答 */
export const adminRejectResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.literal("released"),
});

/** POST /api/admin/point-entries/:entryId/reverse の応答 */
export const adminReverseResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.literal("submitted"),
  /** 足した取り消しの行（points はマイナス） */
  entry: adminPointEntrySchema,
});

/**
 * 承認・非承認・取り消しが断られたときの error。
 *   own_progress     … 自分の参加は操作できない（403）
 *   invalid_state    … いまの状態ではその操作はできない（409。ほかの運営が先に操作した場合など）
 *   already_granted  … その人とタスクに、取り消されていない付与がすでにある（409）
 *   already_reversed … その付与はもう取り消されている（409）
 *   not_reversible   … 指定した行はタスク完了の付与ではない（409）
 */
export const ADMIN_ACTION_ERRORS = [
  "own_progress",
  "invalid_state",
  "already_granted",
  "already_reversed",
  "not_reversible",
] as const;
export type AdminActionError = (typeof ADMIN_ACTION_ERRORS)[number];

export type AdminSubmission = z.infer<typeof adminSubmissionSchema>;
export type AdminSubmissionsResponse = z.infer<typeof adminSubmissionsResponseSchema>;
export type AdminParticipant = z.infer<typeof adminParticipantSchema>;
export type AdminParticipantsResponse = z.infer<typeof adminParticipantsResponseSchema>;
export type AdminRecentGrant = z.infer<typeof adminRecentGrantSchema>;
export type AdminRecentGrantsResponse = z.infer<typeof adminRecentGrantsResponseSchema>;
export type AdminApproveResponse = z.infer<typeof adminApproveResponseSchema>;
export type AdminRejectResponse = z.infer<typeof adminRejectResponseSchema>;
export type AdminReverseResponse = z.infer<typeof adminReverseResponseSchema>;
