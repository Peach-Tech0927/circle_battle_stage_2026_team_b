import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { authRoutes } from "./auth/routes";
import { loadUser, requireAdmin, sameOriginOnly } from "./auth/session";
import type { AppEnv } from "./env";
import { authRateLimit, deviceIpRateLimit, writeRateLimit } from "./rate-limit";
import { taskRoutes } from "./tasks/routes";
import { submissionImageRoutes } from "./tasks/submission-image-routes";
import { quizRoutes } from "./tasks/quiz-routes";
import { adminTaskRoutes } from "./tasks/admin-routes";
import { adminQuizRoutes } from "./tasks/admin-quiz-routes";
import { adminApprovalRoutes } from "./tasks/admin-approval-routes";
import { rankingRoutes, timelineRoutes } from "./points/routes";
import { adminMemberRoutes } from "./users/admin-member-routes";
import { adminDeviceRoutes } from "./devices/admin-routes";
import { deviceRoutes } from "./devices/device-routes";
import { adminEncounterRoutes } from "./encounters/admin-routes";
import { meRoutes, userRoutes } from "./users/routes";
import { adminNotificationRoutes } from "./notifications/admin-routes";
import { notificationRoutes } from "./notifications/routes";

export type { Bindings } from "./env";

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
  // クイズの問題の読み取りと編集（#75）。adminTaskRoutes と同じ /api/admin/tasks の下
  .route("/tasks", adminQuizRoutes)
  // メンバーの一覧と、無効化・解除
  .route("/members", adminMemberRoutes)
  // 名札デバイスの登録・割り当て・無効化
  .route("/devices", adminDeviceRoutes)
  // 出会いの一覧・ポイントの付与・取り消し
  .route("/encounters", adminEncounterRoutes)
  // 運営が手で書くお知らせの作成・編集・削除（#61）
  .route("/notifications", adminNotificationRoutes)
  // 承認・非承認・取り消しと、運営が見る一覧（/api/admin/submissions など）
  .route("/", adminApprovalRoutes);

const api = new Hono<AppEnv>()
  .use(sameOriginOnly)
  // ログインの開始と GitHub からの戻りは、それぞれ IP ごとに数える（src/rate-limit.ts）。loadUser の DB の読み取りより先に判定する
  .use("/auth/login", authRateLimit("login"))
  .use("/auth/callback", authRateLimit("callback"))
  // 名札デバイスの API は、鍵を確かめる前に IP ごとに数える（src/rate-limit.ts）。超えた要求では DB を読まないよう、loadUser より先に判定する
  .use("/device/*", deviceIpRateLimit)
  .use(loadUser)
  // /api/admin/ 以下は、どこに書いたルートでも必ず運営チェックを通す。
  // ルートより先に登録する必要があるので、この行は下の .route より上に置くこと
  .use("/admin/*", requireAdmin)
  // 書き込みは、ログイン中の人ごとに数える。未ログインの 401 と、運営でない人の 403 を先に返させるため、
  // loadUser と requireAdmin のあと、ルートより前に置く
  .use(writeRateLimit)
  .route("/auth", authRoutes)
  // 名札デバイスが使う入口。ログインではなく、デバイスの鍵（Authorization: Bearer）で確かめる
  .route("/device", deviceRoutes)
  .route("/admin", adminRoutes)
  .route("/tasks", taskRoutes)
  // 提出物に添付した画像の読み出し（#75）。本人と運営だけが読める。ログインの確認はルートの中で付けている
  .route("/submission-images", submissionImageRoutes)
  // クイズの回答（#75）。taskRoutes と同じ /api/tasks の下
  .route("/tasks", quizRoutes)
  .route("/ranking", rankingRoutes)
  .route("/timeline", timelineRoutes)
  .route("/me", meRoutes)
  .route("/users", userRoutes)
  .route("/notifications", notificationRoutes);

/**
 * /api の応答に付けるセキュリティヘッダー。API は JSON とリダイレクトしか返さないので、CSP は何も読み込ませない形にする。
 * 画面（HTML）と静的ファイルのヘッダーは apps/web/public/_headers で付ける
 */
const apiSecureHeaders = secureHeaders({
  contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
  xFrameOptions: "DENY",
  // 画面（_headers）と同じにする
  referrerPolicy: "strict-origin-when-cross-origin",
  // HSTS は一度配ると長く残り、includeSubDomains は独自ドメインのサブドメインにも及ぶ。
  // 本番のドメインが決まるまでは付けない（画面の _headers にも入れていない）
  strictTransportSecurity: false,
});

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
  // エラーや 404 の応答にも付けるよう、ルートより先に登録する
  .use("/api/*", apiSecureHeaders)
  .route("/api", api)
  // /api 以下の知らないパスは、HTML ではなく JSON の 404 を返す
  .all("/api/*", (c) => c.json({ ok: false, error: "not_found" }, 404));

/** フロントの RPC クライアント用。型としてだけ import すること */
export type AppType = typeof app;
