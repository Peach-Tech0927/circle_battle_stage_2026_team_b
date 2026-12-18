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

/** 失敗した応答の状態コードから、投げる例外を作る。401 だけは見分けられるよう UnauthorizedError にする */
export function responseError(status: number): Error {
  return status === 401 ? new UnauthorizedError() : new Error(`API が ${status} を返しました`);
}

/** 読み込みの失敗の種類。unauthorized はログインし直せば直り、failed は少し待ってやり直せば直りうる */
export type LoadFailure = "unauthorized" | "failed";

export function failureOf(e: unknown): LoadFailure {
  return e instanceof UnauthorizedError ? "unauthorized" : "failed";
}
