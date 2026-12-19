import type { RateLimit } from "@cloudflare/workers-types";
import { createMiddleware } from "hono/factory";
import { loginErrorRedirect } from "./auth/routes";
import type { AppEnv } from "./env";

// レート制限（#44）。Workers の Rate Limiting バインディングを使う。上限と期間は apps/web/wrangler.jsonc の "ratelimits" で決める。
//   書き込み（/api/* の POST・PATCH・PUT・DELETE） … ログイン中の人ごと（WRITE_RATE_LIMITER）
//   ログインの開始と GitHub からの戻り（GET）      … IP ごと（AUTH_RATE_LIMITER）
// そのほかの GET は数えない。
// 数え方は Cloudflare の拠点ごとのおおよその値で、上限をいくらか超えて通ることがある（厳密な上限ではなく、連打や往復を抑える目的）。
// バインディングが無いとき（vitest、設定のない環境）は素通しにする。判定が例外を投げたときもログに残して通す
// （レート制限の障害で、全員の操作が止まらないように）。

/** 制限を超えたときに、待ってほしい秒数。wrangler.jsonc の period（60 秒）と同じにする */
export const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

const WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/**
 * key で 1 回数え、まだ上限の中なら true。バインディングが無い・判定が例外を投げたときも true（素通し）。
 * 例外の中身は出さず、名前だけをログに残す
 */
async function withinLimit(limiter: RateLimit | undefined, key: string): Promise<boolean> {
  if (!limiter) return true;
  try {
    const { success } = await limiter.limit({ key });
    return success;
  } catch (e) {
    console.error(
      "レート制限の判定に失敗しました。制限せずに通します:",
      e instanceof Error ? e.name : "unknown",
    );
    return true;
  }
}

/**
 * 書き込みの制限。ログイン中の人の ID ごとに数える（運営も同じ上限）。loadUser と requireAdmin のあとに置く。
 * 未ログインの書き込みは数えずに通し、今までどおりルートの 401（運営の API に運営でない人が書き込むなら requireAdmin の 403）を返させる。
 * 超えたら 429 { ok: false, error: "rate_limited" } と Retry-After を返す
 */
export const writeRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const user = c.var.user;
  if (user && WRITE_METHODS.has(c.req.method)) {
    if (!(await withinLimit(c.env.WRITE_RATE_LIMITER, `user:${user.id}`))) {
      c.header("Retry-After", String(RATE_LIMIT_RETRY_AFTER_SECONDS));
      return c.json({ ok: false as const, error: "rate_limited" as const }, 429);
    }
  }
  await next();
});

/**
 * ログインの開始（/api/auth/login）と GitHub からの戻り（/api/auth/callback）の制限。IP ごとに数える。
 * どちらも画面の移動で開かれるので、超えたら JSON ではなく /login?login_error=rate_limited へ戻す
 * （理由の文は apps/web/src/pages/LoginPage.tsx）。loadUser より前に置き、超えた要求では DB を読まない。
 *
 * IP は Cloudflare が付ける CF-Connecting-IP で見る。本番では Cloudflare が必ず付け直すので、利用者が書き換えたり外したりはできない。
 * 手元（vite + @cloudflare/vite-plugin の Miniflare）でも、Miniflare の入口が、接続元の IP が分かればこのヘッダーを付ける。
 * 無い要求は、素通しにはせず固定のキー（"ip:unknown"）でまとめて数える
 * （ヘッダーを外せば制限を逃れられる、という抜け道を作らないため。手元で無かったとしても、全員で 1 つの枠になるだけで止まりはしない）
 */
export const authRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  // HEAD も GET のルートで処理されるので、同じく数える
  if (c.req.method === "GET" || c.req.method === "HEAD") {
    const ip = c.req.header("CF-Connecting-IP") || "unknown";
    if (!(await withinLimit(c.env.AUTH_RATE_LIMITER, `ip:${ip}`))) {
      return loginErrorRedirect(c, "rate_limited");
    }
  }
  await next();
});
