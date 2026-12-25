import { env } from "cloudflare:workers";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import {
  type NotificationRow,
  type PointEntryRow,
  type ProgressRow,
  type UserRow,
  notifications,
  pointEntries,
  progress,
  sessions,
  users,
} from "../src/db/schema";
import { app } from "../src/index";

// API のテストで使う道具。D1 は同じテストファイルの中で共有されるので、
// ここで作るユーザーやタスクは、ほかのテストと値がぶつからないように毎回別の値にする。

/** GitHub の数値 ID は UNIQUE なので、作るたびに 1 ずつ増やす */
let nextGithubId = 1;

export type LoggedIn = {
  user: UserRow;
  /** そのまま Cookie ヘッダーに入れる値（例: `session=xxxx`） */
  cookie: string;
};

/**
 * ユーザーを 1 人作り、ログインした状態にする。
 * 本物のログインと同じく、Cookie には生の値、sessions.id にはその SHA-256 を入れる（src/auth/session.ts）。
 */
export async function login({
  isAdmin = false,
  name = null,
  avatarUrl = null,
}: { isAdmin?: boolean; name?: string | null; avatarUrl?: string | null } = {}): Promise<LoggedIn> {
  const db = drizzle(env.DB);
  const now = new Date().toISOString();
  const githubId = nextGithubId++;
  const [user] = await db
    .insert(users)
    .values({
      id: crypto.randomUUID(),
      githubId,
      githubUsername: `${isAdmin ? "admin" : "member"}-${githubId}`,
      name,
      avatarUrl,
      isAdmin,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!user) throw new Error("テスト用のユーザーを作れませんでした");

  const token = randomToken();
  await db.insert(sessions).values({
    id: await sha256Hex(token),
    userId: user.id,
    // 期限は UNIX 秒。テストの途中で切れないよう 1 時間先にする
    expiresAt: Math.floor(Date.now() / 1000) + 60 * 60,
    createdAt: now,
  });
  return { user, cookie: `session=${token}` };
}

/** メンバー（運営ではない人）としてログインする */
export const loginAsMember = () => login({ isAdmin: false });

/** 運営としてログインする */
export const loginAsAdmin = () => login({ isAdmin: true });

/**
 * API にリクエストを送る。テスト用の D1 などが入った env を毎回渡す。
 * Origin ヘッダーは付けない（sameOriginOnly は Origin がないリクエストを通す）。
 * 付けて試すときは、`http://localhost` にすると同じサイトからのリクエストとして扱われる。
 */
export function request(path: string, init: RequestInit = {}) {
  return app.request(path, init, env);
}

/**
 * JSON を送る。Content-Type を付けないと、API は本文を JSON として読まず 400 になるので、ここで必ず付ける。
 * cookie には login() が返した値を渡す。省略すると未ログインになる。
 * headers には、Origin などほかに付けたいヘッダーを渡す。
 */
export function sendJson(
  method: "POST" | "PATCH" | "PUT",
  path: string,
  body: unknown,
  cookie?: string,
  headers: Record<string, string> = {},
) {
  return request(path, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });
}

/** JSON を送らないリクエスト（GET や DELETE）。cookie を省略すると未ログインになる */
export function send(method: "GET" | "DELETE", path: string, cookie?: string) {
  return request(path, { method, headers: cookie ? { Cookie: cookie } : {} });
}

/**
 * 進捗の行を DB に直接入れる。参加の API ができるまでの、削除などのテストの下ごしらえ用。
 * released のときは理由も要る（CHECK progress_released_reason）ので、運営の非承認として入れる
 */
export async function insertProgress(
  taskId: string,
  userId: string,
  status: ProgressRow["status"] = "in_progress",
) {
  const now = new Date().toISOString();
  const [row] = await drizzle(env.DB)
    .insert(progress)
    .values({
      id: crypto.randomUUID(),
      taskId,
      userId,
      status,
      releasedReason: status === "released" ? "admin" : null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("テスト用の進捗を作れませんでした");
  return row;
}

/** insertGrant・insertReversal で、日時やタスク名を指定したいときに渡す */
export type EntryOptions = {
  /** 付与・取り消しの日時（ISO 8601, UTC、ミリ秒付き）。省略するといま */
  createdAt?: string;
  /** 付与した時点のタスク名。省略すると「タスク」 */
  taskTitle?: string;
};

/**
 * 台帳の付与の行を DB に直接入れる。承認の API ができるまでの下ごしらえ用。
 * 本物の承認と同じく、行の持ち主は進捗の参加者にする
 */
export async function insertGrant(
  progressRow: ProgressRow,
  points = 10,
  { createdAt, taskTitle }: EntryOptions = {},
) {
  const [row] = await drizzle(env.DB)
    .insert(pointEntries)
    .values({
      id: crypto.randomUUID(),
      userId: progressRow.userId,
      points,
      reason: "task",
      progressId: progressRow.id,
      taskTitle: taskTitle ?? "タスク",
      dedupeKey: `grant:${progressRow.id}:${crypto.randomUUID()}`,
      createdAt: createdAt ?? new Date().toISOString(),
    })
    .returning();
  if (!row) throw new Error("テスト用の付与の行を作れませんでした");
  return row;
}

/** 付与の行を取り消すマイナスの行を DB に直接入れる */
export async function insertReversal(
  grant: PointEntryRow,
  { createdAt }: Pick<EntryOptions, "createdAt"> = {},
) {
  const [row] = await drizzle(env.DB)
    .insert(pointEntries)
    .values({
      id: crypto.randomUUID(),
      userId: grant.userId,
      points: -grant.points,
      reason: "reversal",
      progressId: grant.progressId,
      reversesEntryId: grant.id,
      taskTitle: grant.taskTitle,
      dedupeKey: `reverse:${grant.id}`,
      createdAt: createdAt ?? new Date().toISOString(),
    })
    .returning();
  if (!row) throw new Error("テスト用の取り消しの行を作れませんでした");
  return row;
}

/** D1 の 1 文あたりのバインド変数の上限 */
const D1_MAX_BOUND_PARAMS = 100;

/**
 * 行をまとめて DB に直接入れる。一覧の上限（200 件）を試すときなど、多くの行を速く入れるため。
 * D1 は 1 文のバインド変数が 100 までなので、その範囲に収まる行数ずつの INSERT に分け、1 回の batch で流す
 */
export async function insertMany<T extends SQLiteTable>(table: T, rows: T["$inferInsert"][]) {
  if (rows.length === 0) return;
  const db = drizzle(env.DB);
  // drizzle は渡していない列も値として埋めるので、表の列の数で数える
  const columns = Object.keys(getTableColumns(table)).length;
  const size = Math.max(1, Math.floor(D1_MAX_BOUND_PARAMS / columns));
  const statements = [];
  for (let i = 0; i < rows.length; i += size) {
    statements.push(db.insert(table).values(rows.slice(i, i + size)));
  }
  const [first, ...rest] = statements;
  if (first) await db.batch([first, ...rest]);
}

/** insertNotification で入れる通知。省いた項目は、kind に合う値（CHECK notifications_kind_fields を通る値）にする */
export type NotificationValues = {
  kind?: NotificationRow["kind"];
  recipientId?: string | null;
  taskId?: string | null;
  title?: string;
  body?: string | null;
  points?: number | null;
  createdBy?: string | null;
  /** 省くといま */
  createdAt?: string;
};

/**
 * 通知の行を DB に直接 1 行入れる（#61）。一覧・件数・既読のテストの下ごしらえ用。
 * 既定は全員向けのお知らせ。本人あての種類（approved など）は recipientId と taskId を渡す（encounter_granted・admin_granted は recipientId だけ）
 */
export async function insertNotification({
  kind = "announcement",
  recipientId = null,
  taskId = null,
  title = "お知らせ",
  body,
  points,
  createdBy = null,
  createdAt,
}: NotificationValues = {}) {
  const now = createdAt ?? new Date().toISOString();
  const [row] = await drizzle(env.DB)
    .insert(notifications)
    .values({
      id: crypto.randomUUID(),
      kind,
      recipientId,
      taskId,
      title,
      body: body !== undefined ? body : kind === "announcement" ? "本文" : null,
      points:
        points !== undefined
          ? points
          : kind === "task_published" || kind === "approved" || kind === "encounter_granted"
            ? 10
            : kind === "reversed"
              ? -10
              : null,
      createdBy,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  if (!row) throw new Error("テスト用の通知を作れませんでした");
  return row;
}

/**
 * その人の既読の境界を、いまの最大の seq まで進める（初めてログインしたときと同じ状態にする）。
 * 同じファイルのほかのテストが入れた全員向けの通知を、その人の未読に数えないため
 */
export async function catchUpNotifications(userId: string) {
  await env.DB.prepare(
    "UPDATE users SET notifications_read_seq = (SELECT coalesce(max(seq), 0) FROM notifications) WHERE id = ?",
  )
    .bind(userId)
    .run();
}
