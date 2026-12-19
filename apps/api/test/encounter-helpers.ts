import { env } from "cloudflare:workers";
import type { AdminCreateDeviceResponse } from "@app/shared";
import { expect } from "vitest";
import { randomHex } from "../src/auth/crypto";
import { request, sendJson } from "./helpers";

// 名札デバイスと出会いのテスト（devices.test.ts・encounters.test.ts）で使う道具。
// D1 は同じファイルの中で共有されるので、beacon_id やユーザーは毎回新しく作る。

/** 本文なしの POST。hc の $post({ param }) と同じく、Content-Type も付けない */
export function post(path: string, cookie?: string, headers: Record<string, string> = {}) {
  return request(path, {
    method: "POST",
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers },
  });
}

/** 運営の API でデバイスを登録し、デバイスと鍵を返す */
export async function registerDevice(adminCookie: string, label = "StickC 1 号機") {
  const res = await sendJson("POST", "/api/admin/devices", { label }, adminCookie);
  expect(res.status).toBe(201);
  return (await res.json()) as AdminCreateDeviceResponse;
}

/** 運営の API でデバイスに持ち主を割り当てる（null なら外す） */
export function assignDevice(deviceId: string, userId: string | null, adminCookie: string) {
  return sendJson("POST", `/api/admin/devices/${deviceId}/assign`, { userId }, adminCookie);
}

/** デバイスとして出会いを送る。apiKey を省くと Authorization を付けない */
export function sendEncounter(apiKey: string | undefined, body: unknown) {
  return request("/api/device/encounters", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

/** SQL を 1 文流す */
export const run = (sql: string, ...params: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...params)
    .run();

/** SQL で全行を読む */
export const all = async <T = Record<string, unknown>>(sql: string, ...params: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...params)
      .all<T>()
  ).results;

/** デバイスの行を DB に直接入れる（鍵は使わない下ごしらえ用）。ID を返す */
export async function insertDeviceRow(userId: string | null, status = "active") {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await run(
    "INSERT INTO devices (id, label, beacon_id, api_key_hash, user_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    id,
    "テスト用",
    randomHex(6),
    randomHex(32),
    userId,
    status,
    now,
    now,
  );
  return id;
}

export type EncounterRowOptions = {
  metAt?: string;
  metOn?: string;
  grantedAt?: string | null;
  cancelledAt?: string | null;
};

/**
 * 2 人の出会いの行を DB に直接入れる。2 人の順番はここで ID の順にそろえる。
 * 参照先のデバイスは、持ち主のいないデバイスを毎回作って使う（1 人 1 台の索引に当たらないように）
 */
export async function insertEncounterRow(
  a: string,
  b: string,
  { metAt, metOn, grantedAt = null, cancelledAt = null }: EncounterRowOptions = {},
) {
  const id = crypto.randomUUID();
  const [low, high] = a < b ? [a, b] : [b, a];
  const at = metAt ?? new Date().toISOString();
  await run(
    `INSERT INTO encounters (id, user_low_id, user_high_id, met_on, met_at, received_at, observer_device_id, peer_device_id, granted_at, cancelled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    low,
    high,
    metOn ?? at.slice(0, 10),
    at,
    at,
    await insertDeviceRow(null),
    await insertDeviceRow(null),
    grantedAt,
    cancelledAt,
  );
  return id;
}
