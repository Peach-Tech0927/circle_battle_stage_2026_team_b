import { deviceEncounterInputSchema, deviceEncounterResponseSchema } from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { sha256Hex } from "../auth/crypto";
import { jsonBodyLimit } from "../body-limit";
import { type DeviceRow, devices } from "../db/schema";
import { recordEncounter } from "../encounters/record";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";
import { deviceRateLimit } from "../rate-limit";

// 名札デバイスが使う API（/api/device）。運営用でもログイン必須でもない、別の入口。
// 認証は Authorization: Bearer <鍵>。Cookie を使わないので CSRF の対象にならない
// （sameOriginOnly は Origin ヘッダーが付いていて違うときだけ断る作りで、デバイスは Origin を付けないので通る）。
// レート制限は 2 段。鍵を確かめる前の IP ごとの枠は index.ts で、鍵を確かめたあとのデバイスごとの枠はここで掛ける（src/rate-limit.ts）。

/** デバイスの API の Env。鍵で確かめたデバイスを c.var.device に入れる（ほかのルートには広げない） */
export type DeviceEnv = {
  Bindings: AppEnv["Bindings"];
  Variables: AppEnv["Variables"] & { device: DeviceRow };
};

/**
 * DB の例外から、ログに出してよい部分だけを取り出す。
 * drizzle は DB の例外を包み、そのメッセージに SQL とバインドした値を入れる。鍵のハッシュを条件や値に使う文が失敗すると、
 * 例外をそのままログに出しただけでハッシュが残る。包まれた元の例外（D1 のエラー。制約の名前などで、値は入らない）の
 * メッセージだけを出す。元の例外が無ければ、種類の名前だけにする
 */
export function dbFailureSummary(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  return error.cause instanceof Error ? `${error.name}: ${error.cause.message}` : error.name;
}

/** Bearer のあとの鍵。randomToken の形（base64url の 43 文字）だけを受け取り、それ以外は DB を引かずに断る */
const BEARER = /^Bearer ([0-9A-Za-z_-]{43})$/;

/**
 * 鍵の確認。鍵の SHA-256 を api_key_hash から引く（DB には鍵そのものを置かない。セッションと同じやり方）。
 * ヘッダーが無い・鍵が合わないときは 401、無効のデバイスは 403。鍵はログにも応答にも出さない
 */
export const requireDevice = createMiddleware<DeviceEnv>(async (c, next) => {
  const key = BEARER.exec(c.req.header("Authorization") ?? "")?.[1];
  if (!key) return c.json({ ok: false, error: "unauthorized" }, 401);
  let device: DeviceRow | undefined;
  try {
    [device] = await drizzle(c.env.DB)
      .select()
      .from(devices)
      .where(eq(devices.apiKeyHash, await sha256Hex(key)))
      .limit(1);
  } catch (error) {
    // 例外をそのまま共通のハンドラーへ流すと、鍵のハッシュがログに出る（dbFailureSummary のコメントを参照）
    console.error("デバイスの鍵の確認に失敗しました", dbFailureSummary(error));
    return c.json({ ok: false, error: "internal_server_error" }, 500);
  }
  if (!device) return c.json({ ok: false, error: "unauthorized" }, 401);
  if (device.status !== "active") return c.json({ ok: false, error: "device_disabled" }, 403);
  c.set("device", device);
  await next();
});

export const deviceRoutes = new Hono<DeviceEnv>()
  // 鍵の確認を本文の上限・検証より先に置き、鍵が無いリクエストは本文の中身にかかわらず 401 にする
  .use(requireDevice)
  // 鍵を確かめたデバイスごとに数える。本文を読む前に断る
  .use(deviceRateLimit)

  // 「会った」の記録。記録だけで、ポイントは運営が付与したときに付く
  .post("/encounters", jsonBodyLimit, jsonInput(deviceEncounterInputSchema), async (c) => {
    const input = c.req.valid("json");
    const outcome = await recordEncounter(c.env.DB, {
      observerDeviceId: c.var.device.id,
      peerBeaconId: input.peerBeaconId,
      ageSec: input.ageSec,
      rssi: input.rssi,
      durationSec: input.durationSec,
      now: new Date(),
    });
    switch (outcome.kind) {
      case "unknown_device":
        return c.json({ ok: false, error: "unauthorized" }, 401);
      case "device_disabled":
        return c.json({ ok: false, error: "device_disabled" }, 403);
      case "ignored":
        // デバイスがやり直さないよう 200 で返す
        return c.json(
          deviceEncounterResponseSchema.parse({
            ok: true,
            result: "ignored",
            reason: outcome.reason,
          }),
          200,
        );
      default:
        return c.json(
          deviceEncounterResponseSchema.parse({
            ok: true,
            result: outcome.kind,
            peerName: outcome.peerName,
          }),
          200,
        );
    }
  });
