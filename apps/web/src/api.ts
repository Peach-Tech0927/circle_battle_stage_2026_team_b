import type { AppType } from "@app/api";
import { hc } from "hono/client";

/** API の型つきクライアント。画面と API は同じドメインなので、相対パスで呼ぶ */
export const client = hc<AppType>("/");

/** API が 401 を返した（ログインの期限が切れたなど）。通信の失敗とは分けて、ログインし直してもらう */
export class UnauthorizedError extends Error {
  constructor() {
    super("API が 401 を返しました");
    this.name = "UnauthorizedError";
  }
}

/** API が 429 を返した（操作が多すぎて、レート制限に当たった）。少し待てば直る */
export class RateLimitedError extends Error {
  constructor() {
    super("API が 429 を返しました");
    this.name = "RateLimitedError";
  }
}

/** レート制限（429）に当たったときに見せる文。操作の結果の表示はどこもこの文にする */
export const RATE_LIMITED_MESSAGE = "操作が多すぎます。少し待ってからもう一度お試しください。";

/**
 * 失敗した応答の状態コードから、投げる例外を作る。
 * 401 は UnauthorizedError、429 は RateLimitedError にして、ほかの失敗と見分けられるようにする
 */
export function responseError(status: number): Error {
  if (status === 401) return new UnauthorizedError();
  if (status === 429) return new RateLimitedError();
  return new Error(`API が ${status} を返しました`);
}

/**
 * 失敗の種類。unauthorized はログインし直せば直り、rate_limited と failed は少し待ってやり直せば直りうる。
 * rate_limited は書き込みでだけ起きる（GET は制限しない）が、例外から分けるときにまとめて扱う
 */
export type LoadFailure = "unauthorized" | "rate_limited" | "failed";

export function failureOf(e: unknown): LoadFailure {
  if (e instanceof UnauthorizedError) return "unauthorized";
  if (e instanceof RateLimitedError) return "rate_limited";
  return "failed";
}
