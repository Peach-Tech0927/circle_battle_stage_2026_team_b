import type { HealthResponse } from "@app/shared";
// グローバルの型に頼らず明示的に import する（フロント側の型チェックからもこのファイルが読まれるため）
import type { D1Database } from "@cloudflare/workers-types";
import { count } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { healthChecks } from "./db/schema";

/** Worker に渡されるバインディング。apps/web/wrangler.jsonc と合わせる */
export type Bindings = {
  DB: D1Database;
};

async function readHealth(d1: D1Database): Promise<HealthResponse> {
  const [row] = await drizzle(d1).select({ value: count() }).from(healthChecks);
  return { ok: true, count: row?.value ?? 0, checkedAt: new Date().toISOString() };
}

const api = new Hono<{ Bindings: Bindings }>()
  // API → D1 の読み取りの確認。書き込まない
  .get("/health", async (c) => c.json(await readHealth(c.env.DB)))
  // 画面 → API → D1 の書き込みの確認。1 行書いて件数を読む。
  // TODO: 雛形の確認用。誰でも DB に書き込めるので、インターネットに公開する前に消すこと
  .post("/health", async (c) => {
    await drizzle(c.env.DB).insert(healthChecks).values({ checkedAt: new Date().toISOString() });
    return c.json(await readHealth(c.env.DB));
  });

export const app = new Hono<{ Bindings: Bindings }>()
  .route("/api", api)
  // /api 以下の知らないパスは、HTML ではなく JSON の 404 を返す
  .all("/api/*", (c) => c.json({ ok: false, error: "not_found" }, 404));

/** フロントの RPC クライアント用。型としてだけ import すること */
export type AppType = typeof app;
