import type { HealthResponse } from "@app/shared";
import type { D1Database } from "@cloudflare/workers-types";
import { count } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { authRoutes } from "./auth/routes";
import { loadUser, requireAdmin, sameOriginOnly } from "./auth/session";
import { healthChecks } from "./db/schema";
import type { AppEnv } from "./env";
import { taskRoutes } from "./tasks/routes";
import { adminTaskRoutes } from "./tasks/admin-routes";
import { adminApprovalRoutes } from "./tasks/admin-approval-routes";
import { rankingRoutes, timelineRoutes } from "./points/routes";
import { meRoutes, userRoutes } from "./users/routes";

export type { Bindings } from "./env";

async function readHealth(d1: D1Database): Promise<HealthResponse> {
  const [row] = await drizzle(d1).select({ value: count() }).from(healthChecks);
  return { ok: true, count: row?.value ?? 0, checkedAt: new Date().toISOString() };
}

/** 運営だけが使える API。運営用の API はここに足す */
const adminRoutes = new Hono<AppEnv>()
  // 権限チェックの確認用
  .get("/ping", (c) =>
    c.json({
      ok: true as const,
      githubUsername: c.var.user?.githubUsername ?? null,
    }),
  )
  .route("/tasks", adminTaskRoutes)
  // 承認・非承認・取り消しと、運営が見る一覧（/api/admin/submissions など）
  .route("/", adminApprovalRoutes);

const api = new Hono<AppEnv>()
  .use(sameOriginOnly)
  .use(loadUser)
  // /api/admin/ 以下は、どこに書いたルートでも必ず運営チェックを通す。
  // ルートより先に登録する必要があるので、この行は下の .get や .route より上に置くこと
  .use("/admin/*", requireAdmin)
  // API → D1 の読み取りの確認。書き込まない
  .get("/health", async (c) => c.json(await readHealth(c.env.DB)))
  // 画面 → API → D1 の書き込みの確認。1 行書いて件数を読む。
  // TODO: 雛形の確認用。誰でも DB に書き込めるので、インターネットに公開する前に消すこと
  .post("/health", async (c) => {
    await drizzle(c.env.DB).insert(healthChecks).values({ checkedAt: new Date().toISOString() });
    return c.json(await readHealth(c.env.DB));
  })
  .route("/auth", authRoutes)
  .route("/admin", adminRoutes)
  .route("/tasks", taskRoutes)
  .route("/ranking", rankingRoutes)
  .route("/timeline", timelineRoutes)
  .route("/me", meRoutes)
  .route("/users", userRoutes);

export const app = new Hono<AppEnv>()
  .onError((error, c) => {
    if (error instanceof HTTPException) {
      // validator が返す JSON のエラーも、応答形式をそろえる。
      if (error.status === 400 && error.message === "Malformed JSON in request body") {
        return c.json({ ok: false, error: "invalid_json" }, 400);
      }
      return error.getResponse();
    }
    console.error(error);
    return c.json({ ok: false, error: "internal_server_error" }, 500);
  })
  .route("/api", api)
  // /api 以下の知らないパスは、HTML ではなく JSON の 404 を返す
  .all("/api/*", (c) => c.json({ ok: false, error: "not_found" }, 404));

/** フロントの RPC クライアント用。型としてだけ import すること */
export type AppType = typeof app;
