// z.config({ jitless: true }) は zod.ts で済ませてある。スキーマを作る前に効かせるため、zod はそこから読む
import { z } from "./zod";
import { normalizeNewlines, taskText, taskTextProblem } from "./text";
import { memberQuizSchema, quizInputSchema, quizResultSchema } from "./quiz";

/**
 * 画面に出すアプリ名。変えるときはここだけ直す。
 * （Cloudflare 側のリソース名やパッケージ名には使っていない）
 */
export const APP_NAME = "ももポ";

export { LOGIN_NEXT_MAX, loginPagePath, loginStartPath, safeNextPath } from "./login-next";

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

/**
 * 提出と判定の方式（#75）。discord は Discord で提出して運営が判定、site はサイトで本文を出して運営が判定、
 * quiz はクイズに答えてサーバーが判定する。成長タスクだけが discord 以外を持てる（DB の CHECK tasks_submission_method_growth）。
 * 作成後は変えない（type と同じ扱い）。増やすときはここを変更し、pnpm db:generate を実行する
 */
export const SUBMISSION_METHODS = ["discord", "site", "quiz"] as const;
export const submissionMethodSchema = z.enum(SUBMISSION_METHODS);
export type SubmissionMethod = z.infer<typeof submissionMethodSchema>;

/** 作成画面・作成 API で選べる方式。quiz を選んだときは、同じ本文で問題（quiz）も送る */
export const CREATABLE_SUBMISSION_METHODS = ["discord", "site", "quiz"] as const;
export const creatableSubmissionMethodSchema = z.enum(
  CREATABLE_SUBMISSION_METHODS,
  "提出のしかたは「Discord で提出」「サイトで提出」「クイズ」のどれかを選んでください",
);
export type CreatableSubmissionMethod = z.infer<typeof creatableSubmissionMethodSchema>;

/** 画面に出す方式の名前 */
export const SUBMISSION_METHOD_LABELS: Record<SubmissionMethod, string> = {
  discord: "Discord で提出",
  site: "サイトで提出",
  quiz: "クイズ",
};

/** 成長タスクに定員・締め切りを入れようとしたときの、項目ごとのエラー（zod の issue と同じ形） */
export type GrowthLimitIssue = {
  code: "custom";
  path: ["capacity" | "closesAt"];
  message: string;
};

/**
 * 成長タスクは常時解放なので、定員と締め切りを持たせない（DB の CHECK tasks_growth_unlimited と同じ決まり）。
 * 作成のスキーマと、DB の今の値と合わせた結果を見る編集 API の両方で使うため、関数にしている。
 * 未指定（undefined）は数えない（作成では必須のエラーで断られ、編集では今の値と合わせてから渡す）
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
 * ポイントの台帳に行を足した理由。task はタスク完了、reversal は付与の取り消し、
 * adjustment は運営による修正（値だけ定義し、初期は使わない）、encounter は名札デバイスでの出会い。
 * 増やすときはここを変更し、pnpm db:generate を実行する
 */
export const POINT_ENTRY_REASONS = ["task", "reversal", "adjustment", "encounter"] as const;
export type PointEntryReason = (typeof POINT_ENTRY_REASONS)[number];

/**
 * 「有効な獲得」になる付与の理由。みんなの獲得と、ほかの人に見せる獲得履歴に並ぶ。
 * 画面はこの値で「『タスク名』をクリア」と「◯◯ さんと会った」を出し分ける
 */
export const GRANT_REASONS = ["task", "encounter"] as const;
export type GrantReason = (typeof GRANT_REASONS)[number];

/** 出会い 1 回で、2 人それぞれに付く点数。運営は変えられない（タスクには結び付けない） */
export const ENCOUNTER_POINTS = 10;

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

/**
 * 運営の作成・編集 API（/api/admin/tasks）が返すタスク 1 件。作成者の ID（createdBy）を含む。
 * メンバー向けの API には memberTaskSchema を使う（作成者を返さない）
 */
/**
 * メンバーにも運営にも返してよいタスクの項目。運営だけに返す項目（createdBy など）はここに足さない。
 * taskSchema から omit せず土台を分けるのは、運営向けに項目が増えてもメンバー向けへ自動で混ざらないようにするため
 */
const taskBaseSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  rewardPoints: z.number().int(),
  createdAt: z.string(),
  updatedAt: z.string(),
  status: taskStatusSchema,
  capacity: z.number().int().nullable(),
  closesAt: z.string().nullable(),
  type: taskTypeSchema,
  /** 提出と判定の方式（#75）。成長タスクのほかは、いつも discord */
  submissionMethod: submissionMethodSchema,
});

export const taskSchema = taskBaseSchema.extend({
  createdBy: z.string().nullable(),
});

export type Task = z.infer<typeof taskSchema>;

/**
 * ほかの人に見せてよいユーザー情報。運営かどうか（isAdmin）は含めない（#28 の 6 節）。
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
 * タスクを作るのは運営だけなので、作成者（createdBy）を返すと誰が運営か分かってしまう。
 * #28 の 6 節（ほかの人が運営かどうかを API は返さない）に合わせ、作成者は含めない。
 * 運営の作成・編集 API は taskSchema の形（createdBy あり）で返す
 */
export const memberTaskSchema = taskBaseSchema.extend({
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
});

/**
 * 運営に外された参加の知らせ（タスクの詳細の adminRelease）。外された本人にだけ返す。
 * 取り消した運営の名前は含めない
 */
export const adminReleaseSchema = z.object({
  /** 外された日時（ISO 8601, UTC。progress.updated_at） */
  releasedAt: z.string(),
  /** 運営が書いた理由。書かなかった・この機能の前に外された・無効化で外れたときは null */
  note: z.string().nullable(),
});
export type AdminRelease = z.infer<typeof adminReleaseSchema>;

/**
 * 提出物に添付できる画像の決まり（#75 の PR 2）。画面（選んだときの確認）と API（受け取ったときの確認）、DB の CHECK で同じ値を使う。
 * 種類は、申告された Content-Type や拡張子ではなく、ファイルの先頭のバイトで見分ける（detectSubmissionImageType）。縮小・変換はしない
 */
export const SUBMISSION_IMAGES_MAX = 3;
/** 1 枚の大きさの上限（バイト）。5MB */
export const SUBMISSION_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const SUBMISSION_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const submissionImageTypeSchema = z.enum(SUBMISSION_IMAGE_TYPES);
export type SubmissionImageType = z.infer<typeof submissionImageTypeSchema>;

/** 画面に出す画像の種類の名前 */
export const SUBMISSION_IMAGE_TYPE_LABELS: Record<SubmissionImageType, string> = {
  "image/jpeg": "JPEG",
  "image/png": "PNG",
  "image/webp": "WebP",
};

/** detectSubmissionImageType に渡す、ファイルの先頭のバイト数。WebP は 12 バイト目までを見る */
export const SUBMISSION_IMAGE_SIGNATURE_BYTES = 12;

/**
 * ファイルの先頭のバイトから、画像の種類を見分ける。JPEG・PNG・WebP のどれでもなければ null。
 * JPEG は FF D8 FF、PNG は 89 50 4E 47 0D 0A 1A 0A、WebP は "RIFF" + 4 バイト + "WEBP" で始まる
 */
export function detectSubmissionImageType(head: Uint8Array): SubmissionImageType | null {
  const startsWith = (bytes: readonly number[], offset = 0) =>
    head.length >= offset + bytes.length && bytes.every((byte, i) => head[offset + i] === byte);
  if (startsWith([0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
    return "image/webp";
  }
  return null;
}

/**
 * 提出物に添付した画像 1 枚。中身は GET /api/submission-images/:id で読む（URL は ID から画面で組み立てる）。
 * contentType は、受け取ったときに先頭のバイトで見分けた種類
 */
export const submissionImageSchema = z.object({
  id: z.string(),
  contentType: submissionImageTypeSchema,
  byteSize: z.number().int().min(1),
});
export type SubmissionImage = z.infer<typeof submissionImageSchema>;

/**
 * サイトで提出した内容（#75）。本人と運営にだけ返す。
 * revision は内容を書くたびに 1 増える版で、運営の承認は「見ていた版」と比べる（日時ではなく整数なのは、同じミリ秒の 2 回の書き込みも見分けるため）。
 * 画像を変えたときも版は進む（運営が見ていない画像に差し替えられたまま承認しないため）
 */
export const submissionSchema = z.object({
  /** Markdown のテキスト */
  body: z.string(),
  /** 添付した画像。並びの順（position の順） */
  images: z.array(submissionImageSchema),
  revision: z.number().int().min(1),
  /** 最初に出した日時（ISO 8601, UTC、ミリ秒付き） */
  createdAt: z.string(),
  /** 最後に内容を書いた日時 */
  updatedAt: z.string(),
});
export type Submission = z.infer<typeof submissionSchema>;

/**
 * 判定の依頼が差し戻されたことの知らせ（タスクの詳細の adminReturn、#78）。差し戻された本人にだけ返す。
 * 差し戻した運営の名前は含めない
 */
export const adminReturnSchema = z.object({
  /** 差し戻された日時（ISO 8601, UTC。progress.returned_at） */
  returnedAt: z.string(),
  /** 運営が書いた、直してほしい点 */
  note: z.string(),
});
export type AdminReturn = z.infer<typeof adminReturnSchema>;

/**
 * メンバー向けのタスクの詳細（GET /api/tasks/:taskId）の応答。一覧と共通の memberTaskSchema に、知らせ（adminRelease・adminReturn・approvalReversedAt）と
 * 本人の提出物（submission）、クイズ（quiz・ownQuiz）を足したもの。
 * adminRelease は「その人のそのタスクでの直近の参加が運営に外されたもので、外されてから 30 日以内」のときだけ入り、ほかは null。
 * adminReturn は「本人が参加中で、その参加が差し戻されたことがある」ときだけ、最後の差し戻しの内容が入る。承認待ち・完了のあいだは null。
 * approvalReversedAt は「本人の承認待ちが、運営の承認の取り消しで戻ったもの」のときだけ、取り消された日時が入る（#78）。
 * 取り下げて依頼し直すと null に戻る。
 * submission は、ログイン中の本人の外れていない進捗の提出物（#75）。取り下げ・差し戻しで参加中に戻っていても返す（入力欄の初期値に使う）。
 * どれも一覧（GET /api/tasks）には足さない（返す場所を詳細だけにするため）
 */
export const memberTaskDetailSchema = memberTaskSchema.extend({
  adminRelease: adminReleaseSchema.nullable(),
  adminReturn: adminReturnSchema.nullable(),
  approvalReversedAt: z.string().nullable(),
  submission: submissionSchema.nullable(),
  /** クイズ（#75）。方式が quiz で、本人が参加中のときだけ入る。正解は含めない */
  quiz: memberQuizSchema.nullable(),
  /**
   * 本人が作ったクイズか（#75。作った本人は挑戦できない）。方式が quiz でなければ false。
   * 誰が作ったかは返さない（作成者を返すと誰が運営か分かるため。真偽値だけなら、本人のことしか分からない）
   */
  ownQuiz: z.boolean(),
});
export type MemberTaskDetail = z.infer<typeof memberTaskDetailSchema>;

/**
 * GET /api/tasks の応答。新しい順に LIST_LIMIT 件まで。
 * truncated は、それより古いタスクがあって切り捨てたかどうか
 */
export const memberTaskListSchema = z.object({
  items: z.array(memberTaskSchema),
  truncated: z.boolean(),
});
export type MemberTask = z.infer<typeof memberTaskSchema>;
export type MemberTaskList = z.infer<typeof memberTaskListSchema>;

// ---- 一覧の件数の上限 ----

/**
 * ページ分けをしない一覧（タスク一覧・承認待ち・参加者・ランキング）で返す件数の上限。
 * API は 1 件多く読んで、超えた分を切り捨てたかどうかを truncated で返す。画面の案内の文にも使う
 */
export const LIST_LIMIT = 200;

// ---- タスクのタイトル・説明の文字の決まり ----

/** タイトルの上限（文字数）。DB の CHECK（length() between 1 and 50）と同じ */
export const TASK_TITLE_MAX = 50;
/** 説明の上限（文字数）。DB の CHECK（length() between 1 and 3000）と同じ */
export const TASK_DESCRIPTION_MAX = 3000;

// 文字列の決まり（taskText など）は text.ts にある。quiz.ts からも使うため、index.ts の外に分けている
export { isInvisibleOnly, sanitizeProfileName, taskTextLength } from "./text";

/** 締め切りに指定できる年の下限。上限の 9999 年は、日時の形式（年は 4 桁）で決まる */
const CLOSES_AT_MIN_YEAR = "2000";

/** 締め切りを過去にしようとしたときの、項目のエラー（zod の issue と同じ形） */
export type ClosesAtPastIssue = { code: "custom"; path: ["closesAt"]; message: string };

/**
 * 作成するタスクの締め切りが、いま（now）より後かを確かめる。いまちょうども断る。
 * いまの時刻で結果が変わるのでスキーマには入れず、作成 API と作成画面の両方で呼ぶ。
 * 編集では、過去にして「その場で締め切る」ことを許すので使わない
 */
export function closesAtPastIssues(input: { closesAt?: unknown }, now: Date) {
  const issues: ClosesAtPastIssue[] = [];
  if (typeof input.closesAt === "string") {
    const time = Date.parse(input.closesAt);
    if (!Number.isNaN(time) && time <= now.getTime()) {
      issues.push({
        code: "custom",
        path: ["closesAt"],
        message: "締め切りは現在より後の日時にしてください",
      });
    }
  }
  return issues;
}

/**
 * 作成・編集で共通の入力項目。
 * refine を付けたオブジェクトには omit や pick を使えないので、refine なしの土台として分けている
 */
const taskFieldsSchema = z.strictObject({
  title: taskText("タイトル", TASK_TITLE_MAX, false),

  description: taskText("説明", TASK_DESCRIPTION_MAX, true),

  rewardPoints: z
    .number({
      error: (issue) =>
        issue.input === undefined
          ? "ポイントを入力してください"
          : "ポイントは数値で入力してください",
    })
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
    .refine((value) => value.slice(0, 4) >= CLOSES_AT_MIN_YEAR, {
      message: "締め切り日時は2000年以降にしてください",
      // 形式が違うときは、年のエラーを重ねて出さない。abort にしないのは、createTaskSchema の superRefine まで止まるため
      when: (payload) => payload.issues.length === 0,
    })
    .nullable(),
});

/**
 * タスク作成APIで受け取るデータ。種類と提出のしかた（submissionMethod）は作成時にだけ決める。
 * 提出のしかたは省くと discord。成長タスクのほかで discord 以外を送ったら断る（DB の CHECK tasks_submission_method_growth と同じ決まり）。
 * quiz（クイズの問題、#75）は、提出のしかたがクイズのときは必須、ほかの方式では送れない
 */
export const createTaskSchema = taskFieldsSchema
  .extend({
    type: creatableTaskTypeSchema,
    submissionMethod: creatableSubmissionMethodSchema.default("discord"),
    quiz: quizInputSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.submissionMethod === "quiz" && value.quiz === undefined) {
      ctx.addIssue({ code: "custom", path: ["quiz"], message: "クイズの問題を入力してください" });
    } else if (value.submissionMethod !== "quiz" && value.quiz !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["quiz"],
        message: "問題を送れるのは、提出のしかたがクイズのときだけです",
      });
    }
    if (value.type !== "growth") {
      // 選べない値（enum のエラーがすでに出ている）には、同じ項目へエラーを重ねない
      const method: string = value.submissionMethod;
      if (
        method !== "discord" &&
        (CREATABLE_SUBMISSION_METHODS as readonly string[]).includes(method)
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["submissionMethod"],
          message: "提出のしかたを選べるのは成長タスクだけです",
        });
      }
      return;
    }
    for (const issue of growthLimitIssues(value)) ctx.addIssue(issue);
  });

/**
 * タスク編集APIで受け取るデータ。送った項目だけを変える部分更新で、省いた項目は変えない。
 * 定員・締め切りは null を送ると「なし」に戻る。何も送らない {} は断る。
 * 種類は作成後に変えられないので type を含めない（送られてきたら、ほかの知らない項目と同じく断る）。
 * 成長タスクに定員・締め切りを入れられないことは、DB の今の値と合わせた結果を見て API で確かめる
 */
export const updateTaskSchema = taskFieldsSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, "変更する項目を1つ以上送ってください");

/** スキーマからTypeScriptの型も作る */
export type CreateTaskInput = z.infer<typeof createTaskSchema>;
export type UpdateTaskInput = z.infer<typeof updateTaskSchema>;

// ---- サイトで提出する内容（#75） ----

/** 提出する内容の上限（文字数）。DB の CHECK submissions_body_length（length() between 1 and 3000）と同じ */
export const SUBMISSION_BODY_MAX = 3000;

/**
 * 提出する内容（Markdown のテキスト）。文字数の数え方と、空白だけ・見えない文字だけ・使えない文字を断る決まりは、
 * タスクの説明と同じ（taskText。改行とタブは使える）。画面の「残り◯文字」は taskTextLength で数える
 */
export const submissionBodySchema = taskText("提出する内容", SUBMISSION_BODY_MAX, true);

/**
 * POST /api/tasks/:taskId/participation/submission（判定をお願いする）の本文（任意）。
 * Discord で提出するタスクは本文なし（か {}）、サイトで提出するタスクは body が必須。どちらかは API がタスクの方式を見て決める
 */
export const submitBodySchema = z.strictObject(
  { body: submissionBodySchema.optional() },
  "本文は { body } の形で指定してください",
);

/** PUT /api/tasks/:taskId/participation/submission（承認待ちのあいだに内容を直す）の本文 */
export const editSubmissionBodySchema = z.strictObject(
  { body: submissionBodySchema },
  "本文は { body } の形で指定してください",
);

// 画像つきの提出（#75 の PR 2）は、同じ 2 つのルートに multipart/form-data で送る。
// フォームの値は API がまとめ直してから検証する（同じ名前の欄が複数あれば配列、images・keepImageIds は 1 つでも配列）。
//   body          提出する内容（Markdown のテキスト）
//   images        新しく添付する画像（0〜3 個）
//   keepImageIds  すでに添付してある画像のうち、残すものの ID（送らなければ 1 枚も残さない）
//   revision      修正（PUT）だけ。直し始めたときに読んだ提出物の版。違えば 409 edit_conflict
// JSON の呼び出し（画像なし）は、いままでどおり使える。そのときは添付してある画像を変えない。
// 種類（先頭のバイト）は、ファイルの中身を読む必要があるので、ここではなく API が確かめる

/** 新しく添付する画像のファイル。大きさと枚数は、まとめて数えるため superRefine で見る */
const imageFilesSchema = z.array(z.file("画像はファイルとして送ってください")).default([]);

/** 残す画像の ID。ID の形は、本人の画像の行に含まれるかを API が確かめる */
const keepImageIdsSchema = z
  .array(z.string("残す画像の ID は文字列で指定してください").max(64, "残す画像の ID が長すぎます"))
  .default([]);

/** 画像の枚数（残すものと新しいものの合計）・1 枚の大きさ・残す ID の重なりを確かめる */
function submissionImageIssues(
  // File の型は環境（DOM・Workers）で違うので、ここで使う大きさだけを見る
  value: { images: readonly { size: number }[]; keepImageIds: string[] },
  ctx: z.RefinementCtx,
) {
  if (value.images.length + value.keepImageIds.length > SUBMISSION_IMAGES_MAX) {
    ctx.addIssue({
      code: "custom",
      path: ["images"],
      message: `画像は${SUBMISSION_IMAGES_MAX}枚まで添付できます`,
    });
  }
  value.images.forEach((file, i) => {
    if (file.size === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["images", i],
        message: "空のファイルは添付できません",
      });
    } else if (file.size > SUBMISSION_IMAGE_MAX_BYTES) {
      ctx.addIssue({
        code: "custom",
        path: ["images", i],
        message: `画像は1枚${SUBMISSION_IMAGE_MAX_BYTES / 1024 / 1024}MBまでです`,
      });
    }
  });
  if (new Set(value.keepImageIds).size !== value.keepImageIds.length) {
    ctx.addIssue({
      code: "custom",
      path: ["keepImageIds"],
      message: "残す画像が重なっています",
    });
  }
}

/** POST（判定をお願いする）の multipart の本文。body が要るかは、JSON と同じく API がタスクの方式を見て決める */
export const submitFormSchema = z
  .strictObject(
    {
      body: submissionBodySchema.optional(),
      images: imageFilesSchema,
      keepImageIds: keepImageIdsSchema,
    },
    "送れる欄は body・images・keepImageIds です",
  )
  .superRefine(submissionImageIssues);
export type SubmitForm = z.infer<typeof submitFormSchema>;

/** PUT（承認待ちのあいだに内容を直す）の multipart の本文 */
export const editSubmissionFormSchema = z
  .strictObject(
    {
      body: submissionBodySchema,
      images: imageFilesSchema,
      keepImageIds: keepImageIdsSchema,
      // フォームの値は文字列なので、数字だけの文字列を整数に直す（"1e3" や " 1" を通さない）
      revision: z
        .string("読んだときの版を指定してください")
        .regex(/^[1-9][0-9]{0,8}$/, "版は1以上の整数で指定してください")
        .transform(Number),
    },
    "送れる欄は body・images・keepImageIds・revision です",
  )
  .superRefine(submissionImageIssues);
export type EditSubmissionForm = z.infer<typeof editSubmissionFormSchema>;
// ---- クイズ（#75） ----

// 問題・回答のスキーマと上限は quiz.ts にある
export * from "./quiz";

/** POST /api/tasks/:taskId/participation/quiz-answers の応答。採点の結果と、回答したあとの本人の進捗（合格なら completed） */
export const quizAnswerResponseSchema = quizResultSchema.extend({ progress: myProgressSchema });
export type QuizAnswerResponse = z.infer<typeof quizAnswerResponseSchema>;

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

/**
 * GET /api/ranking の応答。合計が 1 以上の人だけを、合計の多い順に LIST_LIMIT 人まで並べる。
 * truncated は、それより下の人がいて切り捨てたかどうか
 */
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
  truncated: z.boolean(),
  /**
   * ログイン中の本人。順位は一覧からではなく全員の合計から求めるので、一覧に載らない順位でも数値になる。
   * 合計が 0 以下なら rank は null（画面では「—」）
   */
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

/** タイムラインの 1 行。有効な獲得（取り消されていない、タスク完了か出会いの付与）だけ */
export const timelineItemSchema = z.object({
  /** 台帳の行の ID */
  id: z.string(),
  user: publicUserSchema,
  /** task はタスク完了、encounter は出会い。画面が表示を分けるのに使う */
  reason: z.enum(GRANT_REASONS),
  /** どのタスクの分か。画面がタスクへのリンクにする。出会いの行と、タスクに結び付かない修正では null */
  taskId: z.string().nullable(),
  /** 付与した時点のタスク名。出会いでは「◯◯ さんと会った」（◯◯ は付与した時点の相手の表示名） */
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
  /** task はタスク完了、encounter は出会い。本人用（myHistoryItemSchema）では全部の理由に広げる */
  reason: z.enum(GRANT_REASONS),
  /** どのタスクの分か。画面がタスクへのリンクにする。出会いの行と、タスクに結び付かない修正では null */
  taskId: z.string().nullable(),
  taskTitle: z.string(),
  points: z.number().int(),
  createdAt: z.string(),
});

/**
 * 本人に見せる獲得履歴の 1 行。付与・取り消し・運営の修正のすべて。
 * reason が task・encounter で reversed が true なら、あとで取り消された付与。
 * reason が reversal の行は、reversesEntryId が取り消した付与の行を指し、reversedReason がその付与の理由（task か encounter）。
 * reversedReason は reversal の行だけが持ち、それ以外の行は null。取り消した付与が別のページにあっても、
 * 画面が取り消しの言い方（タスクか出会いか）を決められるよう、行ごとに返す
 */
export const myHistoryItemSchema = publicHistoryItemSchema.extend({
  reason: z.enum(POINT_ENTRY_REASONS),
  reversed: z.boolean(),
  reversesEntryId: z.string().nullable(),
  reversedReason: z.enum(GRANT_REASONS).nullable(),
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

/** マイページの「運営に取り消された参加」の 1 件。理由（note）は含めない（タスクの詳細でだけ見せる） */
export const adminReleasedTaskSchema = z.object({
  progressId: z.string(),
  task: z.object({ id: z.string(), title: z.string() }),
  /** 外された日時（ISO 8601, UTC） */
  releasedAt: z.string(),
});

/** マイページに出す「運営に取り消された参加」の件数の上限 */
export const ADMIN_RELEASED_TASKS_LIMIT = 20;

/** GET /api/me/history の応答（マイページの獲得履歴の続き） */
export const myHistoryResponseSchema = z.object({
  items: z.array(myHistoryItemSchema),
  nextCursor: z.string().nullable(),
});

/** GET /api/me/summary の応答。履歴は最初のページだけで、続きは /api/me/history で取る */
export const mySummaryResponseSchema = pointStandingSchema.extend({
  user: userSchema,
  activeTasks: z.array(activeTaskSchema),
  /**
   * 直近の参加が運営に外されたもので、外されてから 30 日以内のタスク。外された日時の新しい順に
   * ADMIN_RELEASED_TASKS_LIMIT 件まで
   */
  adminReleasedTasks: z.array(adminReleasedTaskSchema),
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
export type AdminReleasedTask = z.infer<typeof adminReleasedTaskSchema>;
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
  /** 提出と判定の方式（#75）。site なら、承認は提出物の詳細の画面から行う */
  submissionMethod: submissionMethodSchema,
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

/**
 * GET /api/admin/submissions の応答。判定の依頼が古い順に LIST_LIMIT 件まで。
 * truncated は、それより新しい依頼があって切り捨てたかどうか
 */
export const adminSubmissionsResponseSchema = z.object({
  items: z.array(adminSubmissionSchema),
  truncated: z.boolean(),
});

/**
 * GET /api/admin/submissions/count の応答。承認待ちの参加の数（上限なし）。
 * 一覧は LIST_LIMIT 件で切るので、運営のナビとホームに出す件数は別に数える（#78）
 */
export const adminSubmissionCountResponseSchema = z.object({
  count: z.number().int().nonnegative(),
});

/** 有効な付与（取り消されていない、タスク完了の付与）の行。承認の取り消しには entryId を使う */
const adminGrantSchema = z.object({
  entryId: z.string(),
  points: z.number().int(),
  /** 承認した日時（ISO 8601, UTC） */
  createdAt: z.string(),
});

/** タスクの参加者 1 人。外れた人（released）は含めず、adminReleasedParticipantSchema で別に返す */
export const adminParticipantSchema = z.object({
  progressId: z.string(),
  status: z.enum(["in_progress", "submitted", "completed"]),
  user: publicUserSchema,
  joinedAt: z.string(),
  /** 最後に状態が変わった日時 */
  updatedAt: z.string(),
  /** completed のときだけ、有効な付与の行。ほかの状態では null */
  grant: adminGrantSchema.nullable(),
  /** サイトで提出した内容（#75）の行があるか。取り下げて参加中に戻った進捗でも、内容が残っていれば true */
  hasSubmission: z.boolean(),
  /** クイズ（#75）に回答した回数（合格・不合格の両方）。クイズでないタスクでは 0 */
  quizAttemptCount: z.number().int().nonnegative(),
  /** この参加の最後の差し戻し（日時と、運営が書いた直してほしい点）。差し戻したことがなければ null。状態によらず返す */
  lastReturn: adminReturnSchema.nullable(),
});

/** タスクから外れた参加 1 件（#78）。同じ人が参加し直して、何度も外れることがある */
export const adminReleasedParticipantSchema = z.object({
  progressId: z.string(),
  user: publicUserSchema,
  /**
   * member は本人の辞退、admin は運営が外したもの。
   * 非承認・「参加から外す」・メンバーの無効化は DB で区別していないので、どれも admin になる
   */
  releasedReason: z.enum(PROGRESS_RELEASED_REASONS),
  joinedAt: z.string(),
  releasedAt: z.string(),
  /** 運営が書いた、本人に伝えた理由。書かなかったとき・辞退・無効化では null */
  note: z.string().nullable(),
});

/**
 * GET /api/admin/tasks/:taskId/participants の応答。参加者は参加した順に LIST_LIMIT 人まで。
 * truncated は、それより後に参加した人がいて切り捨てたかどうか。
 * released は外れた参加で、外れた日時の新しい順に LIST_LIMIT 件まで（releasedTruncated は、それより古いものを切り捨てたかどうか）
 */
export const adminParticipantsResponseSchema = z.object({
  task: adminTaskSummarySchema.extend({
    /** 何をしたら完了か。承認するかどうかを決めるときに読む */
    description: z.string(),
    status: taskStatusSchema,
    /** 新しく参加できない理由。空なら募集中。メンバー向けの memberTaskSchema の closedReasons と同じ決め方 */
    closedReasons: z.array(closedReasonSchema),
  }),
  participants: z.array(adminParticipantSchema),
  truncated: z.boolean(),
  released: z.array(adminReleasedParticipantSchema),
  releasedTruncated: z.boolean(),
});

/** 最近の承認 1 件（有効な付与の行）。取り消されたものは含めない */
export const adminRecentGrantSchema = adminGrantSchema.extend({
  progressId: z.string(),
  taskId: z.string(),
  /** 付与した時点のタスク名 */
  taskTitle: z.string(),
  /** タスクの提出のしかた（#75）。クイズは取り消すと参加中に戻るので、確認の文を変えるのに使う */
  submissionMethod: submissionMethodSchema,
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

/**
 * POST /api/admin/progress/:progressId/approve の本文（任意。#75）。
 * submissionRevision は、運営が見ていた提出物の版（submission.revision）。サイトで提出するタスクでは、いまの版と同じでなければ承認しない。
 * Discord で提出するタスクでは見ないので、本文なし（いままでの呼び出し）で通る
 */
export const adminApproveBodySchema = z.strictObject(
  {
    submissionRevision: z
      .number("版は整数で指定してください")
      .int("版は整数で指定してください")
      .min(1, "版は1以上で指定してください")
      .optional(),
  },
  "本文は { submissionRevision } の形で指定してください",
);

/**
 * GET /api/admin/progress/:progressId/submission の応答（#75）。運営が提出物を確かめて承認・非承認する画面で使う。
 * submission は、状態が承認待ちか完了のときだけ入る（本人が取り下げて参加中に戻した内容は、運営に見せない）。
 * grant は、完了のときの有効な付与
 */
export const adminSubmissionDetailSchema = z.object({
  progressId: z.string(),
  status: progressStatusSchema,
  /** 参加した日時（progress.created_at） */
  joinedAt: z.string(),
  /** 判定を依頼した日時（progress.updated_at。adminSubmissionSchema の submittedAt と同じ値） */
  submittedAt: z.string(),
  user: publicUserSchema,
  task: adminTaskSummarySchema,
  submission: submissionSchema.nullable(),
  grant: adminGrantSchema.nullable(),
});
export type AdminSubmissionDetail = z.infer<typeof adminSubmissionDetailSchema>;

/** POST /api/admin/progress/:progressId/approve の応答 */
export const adminApproveResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.literal("completed"),
  /** 足した付与の行 */
  entry: adminPointEntrySchema,
});

// ---- 非承認・参加から外すときに、メンバーに伝える理由（#65） ----

/** 理由の上限（文字数）。DB の CHECK progress_released_note（length() between 1 and 200）と同じ */
export const RELEASED_NOTE_MAX = 200;

/**
 * 理由の文字列。改行を \n にそろえる → 前後の空白を取る → NFC の順に整え、空になったら null（理由なし）にする。
 * 空でなければタスクの説明と同じ決まり（taskTextProblem）で確かめる。改行とタブは使えるが、ほかの制御文字・双方向制御文字・
 * 単独サロゲートは断り、見えない文字だけの値も断る（空白だけは理由なしとして通す）。長さはコードポイントで数える（DB の length() と同じ）。
 * 画面の「残り◯文字」は、同じ順に整えて数える taskTextLength で出せる
 */
const releasedNoteText = z
  .string("理由は文字列で指定してください")
  .overwrite(normalizeNewlines)
  .trim()
  .normalize("NFC")
  .superRefine((value, ctx) => {
    if (value === "") return;
    const message = taskTextProblem(
      value,
      "理由",
      RELEASED_NOTE_MAX,
      true,
      "理由が見えない文字だけになっています",
    );
    if (message) ctx.addIssue({ code: "custom", message });
  })
  .transform((value) => (value === "" ? null : value));

/**
 * POST /api/admin/progress/:progressId/reject の本文（任意）。本文なし・{}・reason が空文字や null なら理由なし。
 * reason が文字列でも null でもない本文、知らない項目がある本文は断る（黙って理由なしにしない）
 */
export const adminRejectBodySchema = z.strictObject(
  { reason: releasedNoteText.nullable().optional() },
  "本文は { reason } の形で指定してください",
);

/** POST /api/admin/progress/:progressId/reject の応答 */
export const adminRejectResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.literal("released"),
});

/**
 * POST /api/admin/progress/:progressId/return の本文。非承認と違い、reason は必須
 * （参加は続くので、何を直せばよいかが分からないと本人が先へ進めない）。整え方と上限は非承認の理由と同じ
 */
export const adminReturnBodySchema = z.strictObject(
  { reason: releasedNoteText.pipe(z.string("直してほしい点を入力してください")) },
  "本文は { reason } の形で指定してください",
);

/** POST /api/admin/progress/:progressId/return の応答 */
export const adminReturnResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.literal("in_progress"),
});

/**
 * POST /api/admin/point-entries/:entryId/reverse の応答。
 * status は戻した先。運営が判定するタスクは承認待ち（submitted）、クイズ（#75）は参加中（in_progress。もう一度答えられる）
 */
export const adminReverseResponseSchema = z.object({
  ok: z.literal(true),
  progressId: z.string(),
  status: z.enum(["submitted", "in_progress"]),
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
 *   submission_changed … 運営が見ていたあとに、本人が提出物を直した（409。承認だけ。読み直してから承認し直す）
 */
export const ADMIN_ACTION_ERRORS = [
  "own_progress",
  "invalid_state",
  "already_granted",
  "already_reversed",
  "not_reversible",
  "submission_changed",
] as const;
export type AdminActionError = (typeof ADMIN_ACTION_ERRORS)[number];

// ---- 運営のメンバーの管理（/api/admin/members） ----

/**
 * 運営が見るメンバー 1 人。運営だけが見るので、運営かどうか（isAdmin）と無効にした日時を含む。
 * メンバー向けの userSchema・publicUserSchema には disabledAt を足さない（本人やほかの人に返さないため）
 */
export const adminMemberSchema = z.object({
  id: z.string(),
  githubUsername: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  isAdmin: z.boolean(),
  /**
   * サーバーの設定（ADMIN_GITHUB_IDS）で運営に決まっている人か。画面から運営を外すことも、無効にすることもできない。
   * 設定に足したあと、まだログインし直していない人は、これが true でも isAdmin は false
   */
  isConfiguredAdmin: z.boolean(),
  /** 無効にした日時（ISO 8601, UTC）。有効な人は null */
  disabledAt: z.string().nullable(),
});

/** GET /api/admin/members の応答。ログインしたことのある人を、最初にログインした順に全員 */
export const adminMembersResponseSchema = z.object({
  items: z.array(adminMemberSchema),
});

/** POST /api/admin/members/:userId/disable・enable・grant-admin・revoke-admin の応答。変えたあとのメンバー */
export const adminMemberActionResponseSchema = z.object({
  ok: z.literal(true),
  member: adminMemberSchema,
});

/**
 * メンバーの無効化・解除と、運営にする・運営から外す操作が断られたときの error
 * （対象がない not_found は 404、操作した人がもう運営でない forbidden は 403）。
 *   cannot_disable_self             … 自分自身は無効にできない（400）
 *   cannot_disable_configured_admin … サーバーの設定で運営に決まっている人は無効にできない（400）
 *   already_disabled                … すでに無効になっている（409。ほかの運営が先に操作した場合など）
 *   not_disabled                    … 無効になっていない（409。解除しようとしたとき）
 *   already_admin                   … すでに運営になっている（409）
 *   member_disabled                 … 無効な人は運営にできない（409。先に有効に戻す）
 *   cannot_revoke_self              … 自分自身は運営から外せない（400。操作した人が必ず残り、運営が 0 人にならない）
 *   cannot_revoke_configured_admin  … サーバーの設定で運営に決まっている人は運営から外せない（400）
 *   not_admin                       … 運営ではない（409。外そうとしたとき）
 */
export const ADMIN_MEMBER_ERRORS = [
  "cannot_disable_self",
  "cannot_disable_configured_admin",
  "already_disabled",
  "not_disabled",
  "already_admin",
  "member_disabled",
  "cannot_revoke_self",
  "cannot_revoke_configured_admin",
  "not_admin",
] as const;
export type AdminMemberError = (typeof ADMIN_MEMBER_ERRORS)[number];

export type AdminMember = z.infer<typeof adminMemberSchema>;
export type AdminMembersResponse = z.infer<typeof adminMembersResponseSchema>;
export type AdminMemberActionResponse = z.infer<typeof adminMemberActionResponseSchema>;

export type AdminSubmission = z.infer<typeof adminSubmissionSchema>;
export type AdminSubmissionsResponse = z.infer<typeof adminSubmissionsResponseSchema>;
export type AdminParticipant = z.infer<typeof adminParticipantSchema>;
export type AdminReleasedParticipant = z.infer<typeof adminReleasedParticipantSchema>;
export type AdminParticipantsResponse = z.infer<typeof adminParticipantsResponseSchema>;
export type AdminRecentGrant = z.infer<typeof adminRecentGrantSchema>;
export type AdminRecentGrantsResponse = z.infer<typeof adminRecentGrantsResponseSchema>;
export type AdminApproveResponse = z.infer<typeof adminApproveResponseSchema>;
export type AdminRejectResponse = z.infer<typeof adminRejectResponseSchema>;
export type AdminReverseResponse = z.infer<typeof adminReverseResponseSchema>;

// ---- 名札デバイスと出会い（docs/encounter-design.html） ----

/** デバイスの状態。active は使える、disabled は無効（紛失もこれで扱う）。増やすときは pnpm db:generate を実行する */
export const DEVICE_STATUSES = ["active", "disabled"] as const;
export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

/** デバイスの名前の上限（文字数）。DB の CHECK（length() between 1 and 30）と同じ */
export const DEVICE_LABEL_MAX = 30;

/**
 * 電波で名乗る ID（beacon_id）の形。サーバーが作る 6 バイトの乱数を、小文字の 16 進 12 文字で書いたもの。
 * DB の CHECK（devices_beacon_id_format）と同じ決まり
 */
export const BEACON_ID_PATTERN = /^[0-9a-f]{12}$/;

/** デバイスが「何秒前に会ったか」として送れる上限（7 日）。大昔の出会いを送らせないため */
export const ENCOUNTER_MAX_AGE_SEC = 7 * 24 * 60 * 60;

/** 運営の出会いの一覧の、1 ページの件数 */
export const ADMIN_ENCOUNTER_PAGE_SIZE = 50;

/** お祝い（GET /api/me/encounter-grants）で 1 回に返す件数 */
export const ENCOUNTER_GRANTS_LIMIT = 20;

/** URL や本文で受け取るユーザーの ID の形。画面の isId（apps/web/src/ids.ts）と同じ */
const ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;

/** POST /api/device/encounters の本文。デバイスが送る */
export const deviceEncounterInputSchema = z.strictObject({
  /** 相手の beacon_id */
  peerBeaconId: z
    .string("相手の ID を指定してください")
    .regex(BEACON_ID_PATTERN, "相手の ID は小文字の 16 進 12 文字にしてください"),
  /** 何秒前に会ったか。サーバーが「受け取った時刻 − ageSec」を会った時刻にする（デバイスは時計を持たない） */
  ageSec: z
    .number("ageSec は数値で指定してください")
    .int("ageSec は整数にしてください")
    .min(0, "ageSec は 0 以上にしてください")
    .max(ENCOUNTER_MAX_AGE_SEC, `ageSec は ${ENCOUNTER_MAX_AGE_SEC} 以下にしてください`),
  /** 判定したときの電波の強さ。省略できる */
  rssi: z
    .number("rssi は数値で指定してください")
    .int("rssi は整数にしてください")
    .min(-127, "rssi は -127 以上にしてください")
    .max(20, "rssi は 20 以下にしてください")
    .optional(),
  /** 近くにいた秒数。省略できる */
  durationSec: z
    .number("durationSec は数値で指定してください")
    .int("durationSec は整数にしてください")
    .min(0, "durationSec は 0 以上にしてください")
    .max(86400, "durationSec は 86400 以下にしてください")
    .optional(),
});
export type DeviceEncounterInput = z.infer<typeof deviceEncounterInputSchema>;

/**
 * 記録しなかった理由（result が ignored のとき）。デバイスがやり直さないよう、200 で返す。
 *   no_owner      … 送ってきたデバイスに持ち主がいない（相手の状態にかかわらず、これを返す）
 *   self          … 相手が自分自身
 *   unknown_peer  … 相手の beacon_id が登録されていない
 *   peer_disabled … 相手のデバイスが無効
 *   peer_no_owner … 相手のデバイスに持ち主がいない
 */
export const ENCOUNTER_IGNORED_REASONS = [
  "no_owner",
  "self",
  "unknown_peer",
  "peer_disabled",
  "peer_no_owner",
] as const;
export type EncounterIgnoredReason = (typeof ENCOUNTER_IGNORED_REASONS)[number];

/**
 * POST /api/device/encounters の応答（200）。
 * recorded は記録した、duplicate は同じ 2 人の今日の記録がもうある。peerName（相手の持ち主の表示名、無ければ GitHub のユーザー名）は
 * この 2 つのときだけ返す。持ち主のいないデバイスには、相手の状態も名前も返さない
 */
export const deviceEncounterResponseSchema = z.discriminatedUnion("result", [
  z.object({ ok: z.literal(true), result: z.literal("recorded"), peerName: z.string() }),
  z.object({ ok: z.literal(true), result: z.literal("duplicate"), peerName: z.string() }),
  z.object({
    ok: z.literal(true),
    result: z.literal("ignored"),
    reason: z.enum(ENCOUNTER_IGNORED_REASONS),
  }),
]);
export type DeviceEncounterResponse = z.infer<typeof deviceEncounterResponseSchema>;

/** POST /api/admin/devices の本文。名前は 1 行・1〜30 文字（タスクのタイトルと同じ文字の決まり） */
export const createDeviceSchema = z.strictObject({
  label: taskText("名前", DEVICE_LABEL_MAX, false),
});
export type CreateDeviceInput = z.infer<typeof createDeviceSchema>;

/** POST /api/admin/devices/:deviceId/assign の本文。null は持ち主を外す */
export const assignDeviceSchema = z.strictObject({
  userId: z
    .string("メンバーを選んでください")
    .regex(ID_PATTERN, "メンバーの ID が正しくありません")
    .nullable(),
});
export type AssignDeviceInput = z.infer<typeof assignDeviceSchema>;

/**
 * 運営が見るデバイス 1 台。鍵とそのハッシュは返さない（鍵は登録の応答で 1 回だけ返す）。
 * 持ち主は公開してよい項目だけ（運営かどうかは返さない）
 */
export const adminDeviceSchema = z.object({
  id: z.string(),
  label: z.string(),
  /** 電波で名乗る ID。小文字の 16 進 12 文字 */
  beaconId: z.string(),
  status: z.enum(DEVICE_STATUSES),
  /** 今の持ち主。割り当てていなければ null */
  owner: publicUserSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type AdminDevice = z.infer<typeof adminDeviceSchema>;

/** GET /api/admin/devices の応答。全部のデバイスを登録した順に */
export const adminDevicesResponseSchema = z.object({ items: z.array(adminDeviceSchema) });
export type AdminDevicesResponse = z.infer<typeof adminDevicesResponseSchema>;

/**
 * POST /api/admin/devices の応答（201）。apiKey を返すのはこの 1 回だけで、サーバーにはハッシュしか残らない。
 * 応答には Cache-Control: no-store が付く
 */
export const adminCreateDeviceResponseSchema = z.object({
  ok: z.literal(true),
  device: adminDeviceSchema,
  /** デバイスの鍵（Authorization: Bearer に入れる値）。43 文字 */
  apiKey: z.string(),
});
export type AdminCreateDeviceResponse = z.infer<typeof adminCreateDeviceResponseSchema>;

/** 割り当て・無効化・有効に戻す の応答。変えたあとのデバイス */
export const adminDeviceActionResponseSchema = z.object({
  ok: z.literal(true),
  device: adminDeviceSchema,
});
export type AdminDeviceActionResponse = z.infer<typeof adminDeviceActionResponseSchema>;

/**
 * デバイスの操作が断られたときの error（デバイスがない not_found は 404）。
 *   member_not_found   … 割り当てるメンバーがいない（404）
 *   member_disabled    … 割り当てるメンバーが無効（409）
 *   already_has_device … その人はもう別のデバイスを持っている（409。1 人 1 台）
 *   already_disabled   … もう無効になっている（409）
 *   not_disabled       … 無効になっていない（409。有効に戻そうとしたとき）
 */
export const ADMIN_DEVICE_ERRORS = [
  "member_not_found",
  "member_disabled",
  "already_has_device",
  "already_disabled",
  "not_disabled",
] as const;
export type AdminDeviceError = (typeof ADMIN_DEVICE_ERRORS)[number];

/**
 * 出会いの状態。2 つの日時（grantedAt・cancelledAt）から決まる。
 *   pending   … 未付与
 *   granted   … 付与済み
 *   cancelled … 取り消し済み（grantedAt があれば、付与のあとに取り消してポイントも戻した）
 */
export const ENCOUNTER_STATUSES = ["pending", "granted", "cancelled"] as const;
export type EncounterStatus = (typeof ENCOUNTER_STATUSES)[number];

/** 運営が見る出会い 1 件 */
export const adminEncounterSchema = z.object({
  id: z.string(),
  /** 2 人（ID が文字の順で先の人、後の人の順）。公開してよい項目だけ */
  users: z.tuple([publicUserSchema, publicUserSchema]),
  /** 会った日時（ISO 8601, UTC）。受け取った日時から「何秒前」を引いたもの */
  metAt: z.string(),
  /** 会った日（日本時間、2026-12-19 の形） */
  metOn: z.string(),
  status: z.enum(ENCOUNTER_STATUSES),
  /** ポイントを付けた日時。まだなら null */
  grantedAt: z.string().nullable(),
  /** 取り消した日時。取り消していなければ null */
  cancelledAt: z.string().nullable(),
  /** 判定したときの電波の強さ。送られなければ null */
  rssi: z.number().int().nullable(),
  /** 近くにいた秒数。送られなければ null */
  durationSec: z.number().int().nullable(),
});
export type AdminEncounter = z.infer<typeof adminEncounterSchema>;

/**
 * GET /api/admin/encounters の応答。新しい順（metAt、同じなら id）に ADMIN_ENCOUNTER_PAGE_SIZE 件ずつ。
 * 続きは nextCursor を ?cursor= に渡して取る（タイムラインと同じ形）
 */
export const adminEncountersResponseSchema = z.object({
  items: z.array(adminEncounterSchema),
  nextCursor: z.string().nullable(),
  /** 未付与で取り消していない出会いの数（全体）。最初のページ（cursor なし）だけに入れ、続きのページでは null */
  pendingCount: z.number().int().nonnegative().nullable(),
});
export type AdminEncountersResponse = z.infer<typeof adminEncountersResponseSchema>;

/** POST /api/admin/encounters/grant の応答。付けた出会いの件数（0 件でも 200）。1 件につき 2 人に付く */
export const adminEncounterGrantResponseSchema = z.object({
  ok: z.literal(true),
  grantedCount: z.number().int().nonnegative(),
});
export type AdminEncounterGrantResponse = z.infer<typeof adminEncounterGrantResponseSchema>;

/** POST /api/admin/encounters/:encounterId/cancel の応答。取り消したあとの出会い */
export const adminEncounterCancelResponseSchema = z.object({
  ok: z.literal(true),
  encounter: adminEncounterSchema,
});
export type AdminEncounterCancelResponse = z.infer<typeof adminEncounterCancelResponseSchema>;

/**
 * 出会いの操作が断られたときの error（出会いがない not_found は 404）。
 *   already_cancelled … もう取り消してある（409）
 */
export const ADMIN_ENCOUNTER_ERRORS = ["already_cancelled"] as const;
export type AdminEncounterError = (typeof ADMIN_ENCOUNTER_ERRORS)[number];

/**
 * GET /api/me/encounter-grants のクエリ。after は「この行まで見た」を表す位置（pointCursorSchema の形）。
 * 省くと 24 時間前より後の付与を返す
 */
export const encounterGrantsQuerySchema = z.object({ after: pointCursorSchema.optional() });

/** お祝いの 1 行。本人の、出会いの付与のうち取り消されていないもの */
export const encounterGrantSchema = z.object({
  /** 台帳の行の ID */
  id: z.string(),
  /** 会った相手（公開してよい項目） */
  peer: publicUserSchema,
  points: z.number().int(),
  /** 付与した日時（ISO 8601, UTC） */
  createdAt: z.string(),
  /** この行まで見た、を表す位置。閉じたときに最後の行の値を覚え、次から after に渡す */
  cursor: z.string(),
});
export type EncounterGrant = z.infer<typeof encounterGrantSchema>;

/** GET /api/me/encounter-grants の応答。古い順に ENCOUNTER_GRANTS_LIMIT 件まで */
export const encounterGrantsResponseSchema = z.object({
  items: z.array(encounterGrantSchema),
  /** ENCOUNTER_GRANTS_LIMIT 件を超える分があるか。残りは、見た位置を進めたあとの次の問い合わせで返る */
  hasMore: z.boolean(),
});
export type EncounterGrantsResponse = z.infer<typeof encounterGrantsResponseSchema>;

// ---- お知らせ（#61。ベルに入る通知と、運営が手で書くお知らせ） ----

/**
 * 通知の種類。DB の CHECK（notifications_kind_values）もこの一覧から作る。
 *   announcement   … 運営が手で書くお知らせ（全員向け）
 *   task_published … 新しいタスクの公開（全員向け。open で作ったときだけ）
 *   approved       … 承認された（本人あて）
 *   rejected       … 承認待ちの参加が非承認になった（本人あて）
 *   removed        … 参加中の参加から運営に外された（本人あて）
 *   reversed       … 承認が取り消された（本人あて）
 *   encounter_granted … 出会いのポイントが付いた（本人あて。運営が「ポイントを付ける」を押したとき、出会い 1 件につき 2 人へ 1 件ずつ）
 *   returned       … 判定の依頼が差し戻された（本人あて。参加は続いている）
 *   admin_granted  … 運営になった（本人あて。ほかの運営が画面から運営にしたとき。ADMIN_GITHUB_IDS で運営になったときは作らない）
 */
export const NOTIFICATION_KINDS = [
  "announcement",
  "task_published",
  "approved",
  "rejected",
  "removed",
  "reversed",
  "encounter_granted",
  "returned",
  "admin_granted",
] as const;
export const notificationKindSchema = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

/** お知らせのタイトルの上限（文字数）。DB の CHECK（notifications_title_length）と同じ */
export const NOTIFICATION_TITLE_MAX = 50;
/** お知らせの本文の上限（文字数）。DB の CHECK（notifications_body_length）と同じ */
export const NOTIFICATION_BODY_MAX = 3000;
/** 通知の一覧の 1 ページの件数 */
export const NOTIFICATION_PAGE_SIZE = 20;
/** 未読の件数の上限。応答の count がこの値なら「この件数以上」を表す */
export const UNREAD_COUNT_CAP = 100;

/**
 * 運営が書くお知らせの入力（POST /api/admin/notifications、PATCH /api/admin/notifications/:id）。
 * 作成と編集で同じ形（編集もタイトルと本文の両方が必須の置き換え）。
 * 文字の決まりはタスクのタイトル・説明と同じ（taskText。タイトルは 1 行、本文は改行とタブを許す）
 */
export const announcementInputSchema = z.strictObject({
  title: taskText("タイトル", NOTIFICATION_TITLE_MAX, false),
  body: taskText("本文", NOTIFICATION_BODY_MAX, true),
});
export type AnnouncementInput = z.infer<typeof announcementInputSchema>;

/**
 * 通知の一覧の続きを取るためのカーソル。最後に受け取った行の通し番号（seq）を 10 進の文字列にしたもの。
 * 画面は中身を解釈せず、応答の nextCursor をそのまま次のリクエストに渡す
 */
export const notificationCursorSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,15}$/, "カーソルが正しくありません")
  // 16 桁は 2^53 を超えうるので、安全に扱える整数かも確かめる
  .refine((value) => Number.isSafeInteger(Number(value)), "カーソルが正しくありません");

/**
 * GET /api/notifications のクエリ。cursor を省くと最初のページ。
 * 知らないキー（打ち間違えた ?cursro= など）を黙って捨てて最初のページを返さないよう、strictObject で断る
 */
export const notificationPageQuerySchema = z.strictObject({
  cursor: notificationCursorSchema.optional(),
});

/**
 * メンバー向けの一覧（GET /api/notifications）の 1 件。
 * 書いた運営（created_by）・宛先（recipient_id）・通し番号（seq）・本文は返さない。
 * 運営向けの adminAnnouncementSchema から extend しない（運営向けに項目が増えても、ここへ自動で混ざらないようにするため）
 */
export const notificationItemSchema = z.object({
  id: z.string(),
  kind: notificationKindSchema,
  /** announcement はお知らせのタイトル。encounter_granted は付与した時点の相手の表示名。admin_granted は固定の文。それ以外は、出来事の時点のタスク名 */
  title: z.string(),
  /** task_published は配点、approved・encounter_granted は付与した点数、reversed は差し引いた点数（マイナス）。ほかは null */
  points: z.number().int().nullable(),
  /** どのタスクの通知か。announcement・encounter_granted・admin_granted は null */
  taskId: z.string().nullable(),
  createdAt: z.string(),
  read: z.boolean(),
});

/** GET /api/notifications の応答。新しい順。nextCursor が null なら続きはない */
export const notificationListResponseSchema = z.object({
  items: z.array(notificationItemSchema),
  nextCursor: z.string().nullable(),
});

/** GET /api/notifications/unread-count の応答。UNREAD_COUNT_CAP で切る */
export const unreadCountResponseSchema = z.object({
  count: z.number().int().min(0).max(UNREAD_COUNT_CAP),
});

/** GET /api/notifications/:id の応答（手で書いたお知らせだけ）。書いた運営は返さない */
export const announcementDetailSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  read: z.boolean(),
});

/** 運営向けのお知らせの作成・編集の応答 */
export const adminAnnouncementSchema = z.object({
  id: z.string(),
  title: z.string(),
  body: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type NotificationItem = z.infer<typeof notificationItemSchema>;
export type NotificationListResponse = z.infer<typeof notificationListResponseSchema>;
export type UnreadCountResponse = z.infer<typeof unreadCountResponseSchema>;
export type AnnouncementDetail = z.infer<typeof announcementDetailSchema>;
export type AdminAnnouncement = z.infer<typeof adminAnnouncementSchema>;
