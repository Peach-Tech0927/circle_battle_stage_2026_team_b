import type { RateLimit } from "@cloudflare/workers-types";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { clearLoginTxCookies, loginErrorRedirect } from "./auth/routes";
import type { DeviceEnv } from "./devices/device-routes";
import type { AppEnv, Bindings } from "./env";

// レート制限（#44）。Workers の Rate Limiting バインディングを使う。上限と期間は apps/web/wrangler.jsonc の "ratelimits" で決める。
//   書き込み（/api/* の POST・PATCH・PUT・DELETE。ログアウトの 2 つを除く） … ログイン中の人ごと（WRITE_RATE_LIMITER）
//   ログインの開始と GitHub からの戻り（GET）                                … それぞれ別々に、IP ごと（AUTH_RATE_LIMITER）
//   名札デバイスの API（/api/device/*）                                       … 鍵を確かめる前に IP ごと（DEVICE_IP_RATE_LIMITER）と、
//                                                                               鍵を確かめたあとにデバイスごと（DEVICE_RATE_LIMITER）の 2 段
// そのほかの GET は数えない。
// 数え方は Cloudflare の拠点ごとのおおよその値で、上限をいくらか超えて通ることがある（厳密な上限ではなく、連打や往復を抑える目的）。
// バインディングが無いとき（vitest、設定のない環境）は素通しにする。判定が例外を投げたときもログに残して通す
// （レート制限の障害で、全員の操作が止まらないように）。

/**
 * バインディングの名前。wrangler.jsonc の "ratelimits" の name と同じにする。
 * ずれると本番でバインディングが無い扱いになり、黙って素通しになるので、test/rate-limit.test.ts で設定ファイルと比べている
 */
export const WRITE_RATE_LIMITER = "WRITE_RATE_LIMITER" satisfies keyof Bindings;
export const AUTH_RATE_LIMITER = "AUTH_RATE_LIMITER" satisfies keyof Bindings;
export const DEVICE_IP_RATE_LIMITER = "DEVICE_IP_RATE_LIMITER" satisfies keyof Bindings;
export const DEVICE_RATE_LIMITER = "DEVICE_RATE_LIMITER" satisfies keyof Bindings;

/** 制限を超えたときに、待ってほしい秒数。wrangler.jsonc の period（60 秒）と同じにする */
export const RATE_LIMIT_RETRY_AFTER_SECONDS = 60;

const WRITE_METHODS = new Set(["POST", "PATCH", "PUT", "DELETE"]);

/**
 * 書き込みの制限で数えない・止めないパス。ログアウトと全端末ログアウトは、上限に達していても必ずできるようにする。
 * セッションを盗まれたとき、盗んだ側が書き込みを繰り返して枠を埋めると、持ち主が全端末ログアウトで締め出せなくなるため。
 * どちらもセッションを消すだけで、行は増えない
 */
const WRITE_LIMIT_EXEMPT_PATHS = new Set(["/api/auth/logout", "/api/auth/logout-all"]);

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

/** 制限を超えたときの応答。429 { ok: false, error: "rate_limited" } と Retry-After */
function rateLimited(c: Context) {
  c.header("Retry-After", String(RATE_LIMIT_RETRY_AFTER_SECONDS));
  return c.json({ ok: false as const, error: "rate_limited" as const }, 429);
}

/**
 * 書き込みの制限。ログイン中の人の ID ごとに数える（運営も同じ上限）。loadUser と requireAdmin のあとに置く。
 * 未ログインの書き込みは数えずに通し、今までどおりルートの 401（運営の API に運営でない人が書き込むなら requireAdmin の 403）を返させる。
 * ログアウトの 2 つは数えない（WRITE_LIMIT_EXEMPT_PATHS）。
 * 超えたら 429 { ok: false, error: "rate_limited" } と Retry-After を返す
 */
export const writeRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const user = c.var.user;
  if (user && WRITE_METHODS.has(c.req.method) && !WRITE_LIMIT_EXEMPT_PATHS.has(c.req.path)) {
    if (!(await withinLimit(c.env[WRITE_RATE_LIMITER], `user:${user.id}`))) return rateLimited(c);
  }
  await next();
});

/**
 * ログインの開始（/api/auth/login）と GitHub からの戻り（/api/auth/callback）の制限。IP ごとに、2 つを別々に数える
 * （キーは login:ip:<IP> と callback:ip:<IP>。同じ枠にすると、ログイン 1 回で 2 回分を使い、集まりで一斉にログインすると止まりやすいため）。
 * どちらも画面の移動で開かれるので、超えたら JSON ではなく /login?login_error=rate_limited へ戻す
 * （理由の文は apps/web/src/pages/LoginPage.tsx）。戻りで止めたときは、ログインの途中の Cookie（state と戻り先）も消す。
 * loadUser より前に置き、超えた要求では DB を読まない。
 *
 * IP は Cloudflare が付ける CF-Connecting-IP で見る。本番では Cloudflare が必ず付け直すので、利用者が書き換えたり外したりはできない。
 * 手元（vite + @cloudflare/vite-plugin の Miniflare）でも、Miniflare の入口が、接続元の IP が分かればこのヘッダーを付ける。
 * 無い要求は、素通しにはせず固定のキー（"login:ip:unknown"・"callback:ip:unknown"）でまとめて数える
 * （ヘッダーを外せば制限を逃れられる、という抜け道を作らないため。手元で無かったとしても、全員で 1 つの枠になるだけで止まりはしない）
 */
export function authRateLimit(scope: "login" | "callback") {
  return createMiddleware<AppEnv>(async (c, next) => {
    // HEAD も GET のルートで処理されるので、同じく数える
    if (c.req.method === "GET" || c.req.method === "HEAD") {
      const ip = c.req.header("CF-Connecting-IP") || "unknown";
      if (!(await withinLimit(c.env[AUTH_RATE_LIMITER], `${scope}:ip:${ip}`))) {
        // 戻りの state は一度きりの値。止めたあとに残しても使えないので、ルートと同じく消してから戻す
        if (scope === "callback") clearLoginTxCookies(c);
        return loginErrorRedirect(c, "rate_limited");
      }
    }
    await next();
  });
}

/**
 * 名札デバイスの API（/api/device/*）の 1 段目。鍵を確かめる前に、IP ごとに数える（キーは device:ip:<IP>）。
 * 鍵を間違えた要求（401 になるもの）も数え、同じ IP から鍵を当てずっぽうに試し続けるのを止める。
 * 超えた要求では DB を読まないよう、index.ts で loadUser より前に置く（鍵の確認 requireDevice も DB を読む）。
 * メソッドは問わない（requireDevice が /api/device の全部に掛かっているのと同じ範囲）。
 * IP の見方と、CF-Connecting-IP が無いときに固定のキー（device:ip:unknown）でまとめて数える理由は authRateLimit と同じ。
 * 同じ Wi-Fi の名札は、外から見ると同じ IP になることが多いので、上限（60 秒 120 回）はデバイスごとの上限より大きくしてある
 */
export const deviceIpRateLimit = createMiddleware<AppEnv>(async (c, next) => {
  const ip = c.req.header("CF-Connecting-IP") || "unknown";
  if (!(await withinLimit(c.env[DEVICE_IP_RATE_LIMITER], `device:ip:${ip}`))) {
    return rateLimited(c);
  }
  await next();
});

/**
 * 名札デバイスの API の 2 段目。鍵を確かめたあと（requireDevice のあと）に、デバイスの ID ごとに数える（キーは device:<ID>）。
 * 鍵が合わない（401）・無効のデバイス（403）の要求は、ここまで来ないので数えない（1 段目の IP の枠だけを使う）
 */
export const deviceRateLimit = createMiddleware<DeviceEnv>(async (c, next) => {
  if (!(await withinLimit(c.env[DEVICE_RATE_LIMITER], `device:${c.var.device.id}`))) {
    return rateLimited(c);
  }
  await next();
});
