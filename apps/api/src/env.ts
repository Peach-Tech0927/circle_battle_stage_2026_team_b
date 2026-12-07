// グローバルの型に頼らず明示的に import する（フロント側の型チェックからもこのファイルが読まれるため）
import type { D1Database } from "@cloudflare/workers-types";
import type { UserRow } from "./db/schema";

/** Worker に渡されるバインディングと秘密情報。apps/web の wrangler.jsonc と .dev.vars に合わせる */
export type Bindings = {
  DB: D1Database;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** 運営にする人の GitHub の数値 ID（カンマ区切り）。ログイン時に運営フラグを立てる */
  ADMIN_GITHUB_IDS?: string;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: {
    /** ログイン中のユーザー。未ログインなら null */
    user: UserRow | null;
  };
};
