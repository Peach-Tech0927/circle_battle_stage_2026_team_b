// グローバルの型に頼らず明示的に import する（フロント側の型チェックからもこのファイルが読まれるため）
import type { D1Database, R2Bucket, RateLimit } from "@cloudflare/workers-types";
import type { UserRow } from "./db/schema";

/** Worker に渡されるバインディングと秘密情報。apps/web の wrangler.jsonc と .dev.vars に合わせる */
export type Bindings = {
  DB: D1Database;
  /** 提出物に添付した画像の置き場所（#75）。公開しないバケットで、読み出しは Worker（GET /api/submission-images/:id）を通す */
  SUBMISSION_IMAGES: R2Bucket;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** 運営にする人の GitHub の数値 ID（カンマ区切り）。ログイン時に運営フラグを立てる */
  ADMIN_GITHUB_IDS?: string;
  /** メンバー向けチャンネルの Discord の Webhook の URL（承認でポイントが確定したときに送る）。未設定なら送らない。URL 自体が秘密 */
  DISCORD_MEMBER_WEBHOOK_URL?: string;
  /** 運営向けチャンネルの Discord の Webhook の URL（判定をお願いされたときに送る）。未設定なら送らない。URL 自体が秘密 */
  DISCORD_ADMIN_WEBHOOK_URL?: string;
  /** 書き込みのレート制限（ユーザーごと）。wrangler.jsonc の "ratelimits"。無ければ制限しない（vitest など。src/rate-limit.ts） */
  WRITE_RATE_LIMITER?: RateLimit;
  /** ログインの開始と GitHub からの戻りのレート制限（IP ごと）。無ければ制限しない */
  AUTH_RATE_LIMITER?: RateLimit;
  /** 名札デバイスの API の、鍵を確かめる前のレート制限（IP ごと）。無ければ制限しない */
  DEVICE_IP_RATE_LIMITER?: RateLimit;
  /** 名札デバイスの API の、鍵を確かめたあとのレート制限（デバイスごと）。無ければ制限しない */
  DEVICE_RATE_LIMITER?: RateLimit;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    /** ログイン中のユーザー。未ログインなら null */
    user: UserRow | null;
    /**
     * この応答でセッションの Cookie をもう決めたか（発行・削除。src/auth/session.ts）。
     * loadUser の延長の Cookie は、これが立っていないときだけ付ける（同じ名前の Set-Cookie を 1 つの応答に 2 つ載せない）
     */
    sessionCookieDecided?: true;
  };
};
