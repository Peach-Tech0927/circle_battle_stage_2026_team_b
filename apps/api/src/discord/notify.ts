import { sanitizeProfileName } from "@app/shared";
// Discord の Webhook への通知（#28 の 7 節。#61 でお知らせの作成とタスクの公開を足した）。
// 通知は抜けることがある補助の機能として扱う。送りっぱなしで再送せず、失敗しても例外を外に出さない。
// Webhook の URL はそれ自体が秘密（知っていれば誰でも投稿できる）なので、ログにも例外にも出さない。

/** Discord の本文（content）の上限 */
export const DISCORD_CONTENT_LIMIT = 2000;
/** 表示名を切る長さ（文字数）。GitHub のユーザー名は 39 文字までなので、ふつうの名前は切られない */
const NAME_LIMIT = 100;
/** タスク名を切る長さ（文字数） */
const TITLE_LIMIT = 200;
/** 送信を打ち切るまでの時間。応答のあとに送るので利用者は待たないが、Worker を長く引き止めない */
const DEFAULT_TIMEOUT_MS = 5000;

/** テストで差し替えられるよう、fetch を引数で受け取る */
export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

/**
 * 既定の fetch。呼ぶ時点で globalThis.fetch を引く。
 * 読み込んだ時点で取り出して持っておくと、workerd では Illegal invocation になり、テストの vi.spyOn も効かないため
 */
const defaultFetch: FetchLike = (input, init) => fetch(input, init);

export type SendOptions = {
  fetch?: FetchLike;
  timeoutMs?: number;
};

const ZWSP = "\u200B";

/**
 * 表示名やタスク名を、Discord の本文に埋め込んでも崩れない形にする。
 * 1. 改行などの制御文字を空白にする（行頭の `#` や `>` で見出しや引用にされないよう、1 行に収める）。双方向の制御文字は消す
 * 2. 長すぎる名前を切る。エスケープの途中や絵文字の途中で切らないよう、エスケープの前に、文字（コードポイント）単位で切る
 * 3. Markdown の記号を `\` でエスケープする（`<` は `<@id>` などのメンションや `<t:…>` の表示を止める）
 * 4. `https://…` が自動でリンクになるのを、`:` のあとに幅のない空白を挟んで止める（`\` ではリンクを止められない）
 * メンションの通知そのものは、送るときの allowed_mentions で止める。ここでは見た目だけを整える
 */
export function sanitizeForDiscord(value: string, limit: number): string {
  const oneLine = value
    // oxlint-disable-next-line no-control-regex -- 制御文字を消すのが目的
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ")
    // 双方向の制御文字と C1 制御文字は取り除く。文の向きを変えて、ほかの部分を偽って見せられるため。
    // 絵文字に使う ZWJ（U+200D）と異体字セレクタは残す
    // oxlint-disable-next-line no-control-regex -- 制御文字を消すのが目的
    .replace(/[\u0080-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(oneLine);
  const cut = chars.length > limit ? `${chars.slice(0, limit - 1).join("")}…` : oneLine;
  return (
    cut
      .replace(/[\\*_`~|>[\]()<#:@]/g, (ch) => `\\${ch}`)
      // `-` と `+` は行頭（文面の先頭は名前）でだけ箇条書きや `-#` の小さい文字になるので、先頭だけエスケープする
      .replace(/^[-+]/, (ch) => `\\${ch}`)
      // `\:` のあとに幅のない空白を足し、`https\:` + `//` でもリンクにならないようにする
      .replace(/\\:/g, `\\:${ZWSP}`)
      // `@everyone` などが強調表示されないよう、`@` のあとにも幅のない空白を挟む
      .replace(/\\@/g, `\\@${ZWSP}`)
      // `discord.gg/…` のようにスキームのない書き方でもリンクや招待の表示にならないよう、`.` のあとにも挟む
      .replace(/\./g, `.${ZWSP}`)
  );
}

/** 本文を Discord の上限に収める。名前を切っているので通常は届かないが、念のため最後にも切る */
function clampContent(content: string): string {
  if (content.length <= DISCORD_CONTENT_LIMIT) return content;
  let end = DISCORD_CONTENT_LIMIT - 1;
  // サロゲートペア（絵文字など）の途中で切らないよう、前半で終わるなら 1 つ手前で切る
  const last = content.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  return `${content.slice(0, end)}…`;
}

/**
 * 表示名。画面の displayName と同じく sanitizeProfileName（@app/shared）で整え、
 * 空や見えない文字だけ（整える前に保存された名前も含む）なら GitHub のユーザー名にする
 */
export function displayName(name: string | null | undefined, githubUsername: string): string {
  return sanitizeProfileName(name) ?? githubUsername;
}

export type MemberNotice = {
  /** 表示名（displayName で決めたもの） */
  name: string;
  /** 付与した時点のタスク名 */
  taskTitle: string;
  points: number;
};

/** メンバー向けの文面（#28 の 7 節）。「◯◯ さんが『タスク名』をクリアしました（+10pt）」 */
export function memberApprovedMessage({ name, taskTitle, points }: MemberNotice): string {
  return clampContent(
    `${sanitizeForDiscord(name, NAME_LIMIT)} さんが『${sanitizeForDiscord(taskTitle, TITLE_LIMIT)}』をクリアしました（+${points}pt）`,
  );
}

export type AdminNotice = {
  name: string;
  taskTitle: string;
  /** リクエストを受けたサイト自身の origin（例: `new URL(c.req.url).origin`）。設定は増やさない（#28 の 7 節） */
  origin: string;
};

/** 運営向けの文面（#28 の 7 節）。運営画面（承認待ちの一覧）へのリンクを付ける */
export function adminReviewRequestedMessage({ name, taskTitle, origin }: AdminNotice): string {
  return clampContent(
    `${sanitizeForDiscord(name, NAME_LIMIT)} さんが『${sanitizeForDiscord(taskTitle, TITLE_LIMIT)}』の判定を待っています\n${origin}/admin/submissions`,
  );
}

export type AnnouncementNotice = {
  /** お知らせの ID（詳細のリンクに使う） */
  id: string;
  title: string;
  /** リクエストを受けたサイト自身の origin（例: `new URL(c.req.url).origin`） */
  origin: string;
};

/** お知らせの作成の文面（#61）。タイトルと詳細へのリンクだけで、本文は流さない */
export function announcementPublishedMessage({ id, title, origin }: AnnouncementNotice): string {
  return clampContent(
    `📢 お知らせ「${sanitizeForDiscord(title, TITLE_LIMIT)}」が出ました\n${origin}/notifications/${encodeURIComponent(id)}`,
  );
}

export type TaskPublishedNotice = {
  /** タスクの ID（詳細のリンクに使う） */
  id: string;
  title: string;
  points: number;
  origin: string;
};

/** open でのタスクの作成の文面（#61）。タイトル・配点とタスクへのリンクだけで、説明は流さない */
export function taskPublishedMessage({ id, title, points, origin }: TaskPublishedNotice): string {
  return clampContent(
    `🆕 新しいタスク「${sanitizeForDiscord(title, TITLE_LIMIT)}」（${points} pt）が公開されました\n${origin}/tasks/${encodeURIComponent(id)}`,
  );
}

/** Webhook のパス。`/api/webhooks/<数字の ID>/<トークン>` だけを受け付け、余計なパスが続くものは断る */
const WEBHOOK_PATH = /^\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+$/;

/**
 * Discord の Webhook の URL かどうか。`?wait=true` や `?thread_id=` のようなクエリは通す。設定の間違いで、ほかの宛先に内容を送らないよう、形を厳しく確かめる。
 * 間違っていても、値はログに出さない（打ち間違えた本物の URL も秘密なので）
 */
export function isDiscordWebhookUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === "https:" &&
    (url.hostname === "discord.com" || url.hostname === "discordapp.com") &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    WEBHOOK_PATH.test(url.pathname)
  );
}

/**
 * Webhook に 1 回だけ送る。例外は外に出さない（結果は true / false で返す。呼び出し側は使わなくてよい）。
 * URL が未設定（空や空白だけも含む）なら、何もせず false を返す。.dev.vars.example の `KEY=` は空文字で届くため
 */
export async function postToDiscord(
  webhookUrl: string | undefined,
  content: string,
  { fetch: fetchImpl = defaultFetch, timeoutMs = DEFAULT_TIMEOUT_MS }: SendOptions = {},
): Promise<boolean> {
  const url = webhookUrl?.trim();
  if (!url) return false;
  if (!isDiscordWebhookUrl(url)) {
    console.error("Discord の Webhook の URL の形が正しくないため、通知を送りませんでした");
    return false;
  }
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        content: clampContent(content),
        // 名前やタスク名に @everyone などが入っていても、だれにも通知が飛ばないようにする
        allowed_mentions: { parse: [] },
      }),
      signal: AbortSignal.timeout(timeoutMs),
      // リダイレクト先には URL の確認がかからないので、たどらずに失敗として扱う。
      // "error" は Workers では互換性フラグ（fetch_redirect_error）がないと使えないため、"manual" にして 3xx を失敗にする
      redirect: "manual",
    });
    // 本文は使わないので読まずに捨てる（接続を早く手放すため）
    await res.body?.cancel().catch(() => {});
    // 3xx は res.ok が false なので、ここで失敗になる
    if (!res.ok) {
      console.error(`Discord への通知に失敗しました（HTTP ${res.status}）`);
      return false;
    }
    return true;
  } catch (error) {
    // エラーのメッセージには URL が入ることがあるので出さない。種類（TimeoutError など）だけを残す
    const kind = error instanceof Error ? error.name : typeof error;
    console.error(`Discord への通知に失敗しました（${kind}）`);
    return false;
  }
}

/** 承認でポイントが確定したことを、メンバー向けのチャンネルに送る */
export async function notifyMemberApproved(
  webhookUrl: string | undefined,
  notice: MemberNotice,
  options?: SendOptions,
): Promise<boolean> {
  return postToDiscord(webhookUrl, memberApprovedMessage(notice), options);
}

/**
 * 「判定をお願いする」が押されたことを、運営向けのチャンネルに送る。
 * 判定依頼の API（別の PR）で、状態が実際に変わったときに次の 1 行を足して使う。
 *   runAfterResponse(c, notifyAdminReviewRequested(c.env.DISCORD_ADMIN_WEBHOOK_URL, { name, taskTitle, origin: new URL(c.req.url).origin }));
 */
export async function notifyAdminReviewRequested(
  webhookUrl: string | undefined,
  notice: AdminNotice,
  options?: SendOptions,
): Promise<boolean> {
  return postToDiscord(webhookUrl, adminReviewRequestedMessage(notice), options);
}

/** 運営がお知らせを作ったことを、メンバー向けのチャンネルに送る（#61） */
export async function notifyAnnouncementPublished(
  webhookUrl: string | undefined,
  notice: AnnouncementNotice,
  options?: SendOptions,
): Promise<boolean> {
  return postToDiscord(webhookUrl, announcementPublishedMessage(notice), options);
}

/** 運営がタスクを open で作ったことを、メンバー向けのチャンネルに送る（#61） */
export async function notifyTaskPublished(
  webhookUrl: string | undefined,
  notice: TaskPublishedNotice,
  options?: SendOptions,
): Promise<boolean> {
  return postToDiscord(webhookUrl, taskPublishedMessage(notice), options);
}

/**
 * 応答を返したあとも処理を続けさせる（Workers の waitUntil）。
 * app.request で呼ぶテストなど executionCtx がない場面では、Hono の getter が例外を投げるので、
 * そのときは待たずに走らせるだけにする。
 * 万一 reject しても未処理の例外にならないよう、ここでも受け止める（エラーの中身は URL を含みうるので出さない）
 */
export function runAfterResponse(
  c: { readonly executionCtx: { waitUntil(promise: Promise<unknown>): void } },
  promise: Promise<unknown>,
): void {
  const settled = promise.catch(() => {
    console.error("Discord への通知の処理に失敗しました");
  });
  try {
    c.executionCtx.waitUntil(settled);
  } catch {
    void settled;
  }
}
