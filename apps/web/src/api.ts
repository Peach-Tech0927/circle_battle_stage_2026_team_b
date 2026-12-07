import type { AppType } from "@app/api";
import { hc } from "hono/client";

/** API の型つきクライアント。画面と API は同じドメインなので、相対パスで呼ぶ */
export const client = hc<AppType>("/");
