import { env } from "cloudflare:workers";
import {
  BEACON_ID_PATTERN,
  adminDeviceActionResponseSchema,
  adminDevicesResponseSchema,
} from "@app/shared";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as cryptoModule from "../src/auth/crypto";
import { randomToken, sha256Hex } from "../src/auth/crypto";
import { MAX_BODY_BYTES } from "../src/body-limit";
import { devices } from "../src/db/schema";
import { recordEncounter } from "../src/encounters/record";
import { all, assignDevice, post, registerDevice, run, sendEncounter } from "./encounter-helpers";
import { login, loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";
import { freezeTime } from "./points-helpers";

// 名札デバイスの管理（/api/admin/devices）と、デバイスが使う記録の API（/api/device/encounters）

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** どこにもない ID */
const missingId = "00000000-0000-4000-8000-000000000000";

/** 登録して持ち主を割り当てたデバイスを 1 台用意する */
async function deviceOwnedBy(userId: string, adminCookie: string) {
  const created = await registerDevice(adminCookie);
  expect((await assignDevice(created.device.id, userId, adminCookie)).status).toBe(200);
  return created;
}

/** 2 人のメンバーと、それぞれのデバイス。b は表示名あり */
async function pair() {
  const admin = await loginAsAdmin();
  const a = await loginAsMember();
  const b = await login({ name: "もも" });
  const da = await deviceOwnedBy(a.user.id, admin.cookie);
  const db = await deviceOwnedBy(b.user.id, admin.cookie);
  return { admin, a, b, da, db };
}

const encountersOf = (low: string, high: string) =>
  all<{
    id: string;
    met_on: string;
    met_at: string;
    received_at: string;
    cancelled_at: string | null;
  }>(
    "SELECT id, met_on, met_at, received_at, cancelled_at FROM encounters WHERE user_low_id = ? AND user_high_id = ? ORDER BY received_at",
    low < high ? low : high,
    low < high ? high : low,
  );

describe("POST /api/admin/devices（登録）", () => {
  test("未ログインは 401、メンバーは 403", async () => {
    expect((await sendJson("POST", "/api/admin/devices", { label: "a" })).status).toBe(401);
    const { cookie } = await loginAsMember();
    expect((await sendJson("POST", "/api/admin/devices", { label: "a" }, cookie)).status).toBe(403);
  });

  test("201 で、デバイスと鍵を 1 回だけ返す。DB には鍵のハッシュだけが入る", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/devices", { label: " StickC 1 号機 " }, cookie);
    expect(res.status).toBe(201);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as {
      ok: true;
      apiKey: string;
      device: Record<string, unknown> & { id: string; beaconId: string };
    };
    expect(body.ok).toBe(true);
    expect(body.apiKey).toMatch(/^[0-9A-Za-z_-]{43}$/);
    expect(body.device.beaconId).toMatch(BEACON_ID_PATTERN);
    expect(body.device).toMatchObject({ label: "StickC 1 号機", status: "active", owner: null });
    expect(body.device).not.toHaveProperty("apiKeyHash");
    const [row] = await all<{ api_key_hash: string; beacon_id: string }>(
      "SELECT api_key_hash, beacon_id FROM devices WHERE id = ?",
      body.device.id,
    );
    expect(row?.api_key_hash).toBe(await sha256Hex(body.apiKey));
    expect(row?.beacon_id).toBe(body.device.beaconId);
    expect(JSON.stringify(row)).not.toContain(body.apiKey);
  });

  test("名前が空・31 文字なら 400 invalid_input で、何も入らない", async () => {
    const { cookie } = await loginAsAdmin();
    const before = (await all("SELECT id FROM devices")).length;
    for (const label of ["", "あ".repeat(31)]) {
      const res = await sendJson("POST", "/api/admin/devices", { label }, cookie);
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
      expect(body.error).toBe("invalid_input");
      expect(body.issues.map((issue) => issue.path[0])).toEqual(["label"]);
    }
    expect((await all("SELECT id FROM devices")).length).toBe(before);
  });

  test("JSON 以外の本文は 415、64KB を超える本文は 413", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await request("/api/admin/devices", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "text/plain" },
      body: JSON.stringify({ label: "a" }),
    });
    expect(res.status).toBe(415);
    const big = await sendJson(
      "POST",
      "/api/admin/devices",
      { label: "a", pad: "x".repeat(MAX_BODY_BYTES) },
      cookie,
    );
    expect(big.status).toBe(413);
    expect(await big.json()).toEqual({ ok: false, error: "payload_too_large" });
  });

  test("ほかのサイトからの POST は 403 bad_origin", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/devices", { label: "a" }, cookie, {
      Origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
  });
});

describe("GET /api/admin/devices（一覧）", () => {
  test("登録した順に、持ち主（公開してよい項目）付きで返す。鍵とハッシュは返さない", async () => {
    const admin = await loginAsAdmin();
    const member = await login({ name: "あおい", avatarUrl: "https://example.com/a.png" });
    const first = await registerDevice(admin.cookie, "1 号機");
    const second = await deviceOwnedBy(member.user.id, admin.cookie);

    expect((await send("GET", "/api/admin/devices")).status).toBe(401);
    expect((await send("GET", "/api/admin/devices", member.cookie)).status).toBe(403);

    const res = await send("GET", "/api/admin/devices", admin.cookie);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(first.apiKey);
    expect(text).not.toContain("apiKey");
    const { items } = adminDevicesResponseSchema.parse(JSON.parse(text));
    const mine = items.filter((d) => [first.device.id, second.device.id].includes(d.id));
    expect(mine.map((d) => d.id)).toEqual([first.device.id, second.device.id]);
    expect(mine[0]?.owner).toBeNull();
    expect(mine[1]?.owner).toEqual({
      id: member.user.id,
      githubUsername: member.user.githubUsername,
      name: "あおい",
      avatarUrl: "https://example.com/a.png",
    });
    // 運営かどうかは返さない
    expect(JSON.parse(text).items[0].owner ?? {}).not.toHaveProperty("isAdmin");
  });
});

describe("POST /api/admin/devices/:deviceId/assign（割り当て）", () => {
  test("割り当てと外すことができる", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const { device } = await registerDevice(admin.cookie);

    const res = await assignDevice(device.id, member.user.id, admin.cookie);
    expect(res.status).toBe(200);
    const body = adminDeviceActionResponseSchema.parse(await res.json());
    expect(body.device.owner?.id).toBe(member.user.id);

    const removed = await assignDevice(device.id, null, admin.cookie);
    expect(removed.status).toBe(200);
    expect(adminDeviceActionResponseSchema.parse(await removed.json()).device.owner).toBeNull();
  });

  test("ないデバイスは 404 not_found、ないメンバーは 404 member_not_found", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const { device } = await registerDevice(admin.cookie);
    const r1 = await assignDevice(missingId, member.user.id, admin.cookie);
    expect(r1.status).toBe(404);
    expect(await r1.json()).toEqual({ ok: false, error: "not_found" });
    const r2 = await assignDevice(missingId, null, admin.cookie);
    expect(r2.status).toBe(404);
    const r3 = await assignDevice(device.id, missingId, admin.cookie);
    expect(r3.status).toBe(404);
    expect(await r3.json()).toEqual({ ok: false, error: "member_not_found" });
  });

  test("無効なメンバーは 409 member_disabled で、割り当たらない", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const { device } = await registerDevice(admin.cookie);
    await run(
      "UPDATE users SET disabled_at = ? WHERE id = ?",
      new Date().toISOString(),
      member.user.id,
    );
    const res = await assignDevice(device.id, member.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "member_disabled" });
    const [row] = await all<{ user_id: string | null }>(
      "SELECT user_id FROM devices WHERE id = ?",
      device.id,
    );
    expect(row?.user_id).toBeNull();
  });

  test("別のデバイスを持っている人は 409 already_has_device。同じデバイスへの割り当て直しは通る", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const first = await deviceOwnedBy(member.user.id, admin.cookie);
    const second = await registerDevice(admin.cookie);
    const res = await assignDevice(second.device.id, member.user.id, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "already_has_device" });
    expect((await assignDevice(first.device.id, member.user.id, admin.cookie)).status).toBe(200);
  });

  test("本文の形が違えば 400、JSON 以外は 415", async () => {
    const admin = await loginAsAdmin();
    const { device } = await registerDevice(admin.cookie);
    const res = await sendJson("POST", `/api/admin/devices/${device.id}/assign`, {}, admin.cookie);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_input");
    expect((await post(`/api/admin/devices/${device.id}/assign`, admin.cookie)).status).toBe(415);
  });
});

describe("POST /api/admin/devices/:deviceId/disable・enable", () => {
  test("無効にする → もう一度は 409 already_disabled → 有効に戻す → もう一度は 409 not_disabled。持ち主は残る", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const { device } = await deviceOwnedBy(member.user.id, admin.cookie);

    const disabled = await post(`/api/admin/devices/${device.id}/disable`, admin.cookie);
    expect(disabled.status).toBe(200);
    const body = adminDeviceActionResponseSchema.parse(await disabled.json());
    expect(body.device).toMatchObject({ status: "disabled", owner: { id: member.user.id } });

    const again = await post(`/api/admin/devices/${device.id}/disable`, admin.cookie);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ ok: false, error: "already_disabled" });

    const enabled = await post(`/api/admin/devices/${device.id}/enable`, admin.cookie);
    expect(enabled.status).toBe(200);
    expect(adminDeviceActionResponseSchema.parse(await enabled.json()).device.status).toBe(
      "active",
    );

    const notDisabled = await post(`/api/admin/devices/${device.id}/enable`, admin.cookie);
    expect(notDisabled.status).toBe(409);
    expect(await notDisabled.json()).toEqual({ ok: false, error: "not_disabled" });
  });

  test("ないデバイスは 404、メンバーは 403", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    for (const action of ["disable", "enable"]) {
      const res = await post(`/api/admin/devices/${missingId}/${action}`, admin.cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
      expect((await post(`/api/admin/devices/${missingId}/${action}`, member.cookie)).status).toBe(
        403,
      );
    }
  });
});

describe("POST /api/device/encounters（鍵の確認）", () => {
  const body = { peerBeaconId: "a1b2c3d4e5f6", ageSec: 0 };

  test("Authorization が無い・形が違う・鍵が合わないときは 401", async () => {
    expect((await sendEncounter(undefined, body)).status).toBe(401);
    expect((await sendEncounter("x".repeat(43), body)).status).toBe(401);
    const res = await request("/api/device/encounters", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Basic abc" },
      body: JSON.stringify(body),
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ ok: false, error: "unauthorized" });
  });

  test("鍵が無ければ、本文が壊れていても 401（鍵の確認が先）", async () => {
    const res = await request("/api/device/encounters", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "{",
    });
    expect(res.status).toBe(401);
  });

  test("無効のデバイスは 403 device_disabled", async () => {
    const admin = await loginAsAdmin();
    const { device, apiKey } = await registerDevice(admin.cookie);
    await post(`/api/admin/devices/${device.id}/disable`, admin.cookie);
    const res = await sendEncounter(apiKey, body);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "device_disabled" });
  });

  test("ageSec が範囲の外なら 400、JSON 以外は 415、大きすぎる本文は 413", async () => {
    const admin = await loginAsAdmin();
    const { apiKey } = await registerDevice(admin.cookie);
    for (const ageSec of [-1, 604801, 1.5]) {
      const res = await sendEncounter(apiKey, { ...body, ageSec });
      expect(res.status).toBe(400);
      const json = (await res.json()) as { error: string; issues: { path: string[] }[] };
      expect(json.error).toBe("invalid_input");
      expect(json.issues.map((issue) => issue.path[0])).toEqual(["ageSec"]);
    }
    const plain = await request("/api/device/encounters", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "text/plain" },
      body: JSON.stringify(body),
    });
    expect(plain.status).toBe(415);
    const big = await sendEncounter(apiKey, { ...body, pad: "x".repeat(MAX_BODY_BYTES) });
    expect(big.status).toBe(413);
  });

  test("Origin を付けないデバイスのリクエストは sameOriginOnly を通る", async () => {
    const admin = await loginAsAdmin();
    const { apiKey } = await registerDevice(admin.cookie);
    const res = await sendEncounter(apiKey, body);
    expect(res.status).toBe(200);
  });

  test("/api/device の下の知らないパスは、鍵が無ければ 401、正しい鍵なら 404", async () => {
    const admin = await loginAsAdmin();
    const { apiKey } = await registerDevice(admin.cookie);
    for (const method of ["GET", "POST"]) {
      const anonymous = await request("/api/device/unknown", { method });
      expect(anonymous.status).toBe(401);
      expect(await anonymous.json()).toEqual({ ok: false, error: "unauthorized" });
      const withKey = await request("/api/device/unknown", {
        method,
        headers: { Authorization: `Bearer ${apiKey}` },
      });
      expect(withKey.status).toBe(404);
      expect(await withKey.json()).toEqual({ ok: false, error: "not_found" });
    }
  });
});

describe("DB が失敗したときのログ（鍵とそのハッシュを出さない）", () => {
  /**
   * console.error に渡った値を、文字列にして全部並べる。
   * Error なら message・文字列化したもの・stack と、cause をたどった先も入れる
   */
  function loggedTexts(value: unknown, seen = new Set<unknown>()): string[] {
    if (seen.has(value)) return [];
    seen.add(value);
    if (value instanceof Error) {
      return [value.message, String(value), value.stack ?? "", ...loggedTexts(value.cause, seen)];
    }
    if (typeof value === "string") return [value];
    try {
      return [String(value), JSON.stringify(value) ?? ""];
    } catch {
      return [String(value)];
    }
  }

  /** console.error を差し替え、呼ばれた引数を全部文字列にして返す関数を返す */
  function captureErrors() {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    return {
      spy,
      texts: () => spy.mock.calls.flatMap((args) => args.flatMap((arg) => loggedTexts(arg))),
    };
  }

  test("鍵の確認の SELECT が失敗したら 500 で、ログにも応答にも鍵とハッシュが出ない", async () => {
    const apiKey = randomToken();
    const hash = await sha256Hex(apiKey);
    // 鍵のハッシュで devices を引く文だけ、無い表を読ませて D1 に失敗させる（ほかの文はそのまま流す）
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) =>
      prepare(
        sql.includes('"api_key_hash" = ?') ? sql.replace(/"devices"/g, '"no_such_devices"') : sql,
      ),
    );

    // 前提の確認: drizzle の例外のメッセージには、SQL と一緒に鍵のハッシュが入る
    const raw = await drizzle(env.DB)
      .select()
      .from(devices)
      .where(eq(devices.apiKeyHash, hash))
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(raw).toBeInstanceOf(Error);
    expect((raw as Error).message).toContain(hash);

    const errors = captureErrors();
    const res = await sendEncounter(apiKey, { peerBeaconId: "a1b2c3d4e5f6", ageSec: 0 });
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: "internal_server_error" });
    expect(errors.spy).toHaveBeenCalledWith("デバイスの鍵の確認に失敗しました", expect.any(String));
    for (const logged of [...errors.texts(), text]) {
      expect(logged).not.toContain(apiKey);
      expect(logged).not.toContain(hash);
    }
  });

  test("登録の INSERT が失敗したら 500 で、ログにも応答にも鍵とハッシュが出ず、行も増えない", async () => {
    const { cookie } = await loginAsAdmin();
    const existing = await registerDevice(cookie);
    // 鍵を決まった値にし、beacon_id を登録済みのものにして、beacon_id の一意の索引に当てる
    const apiKey = randomToken();
    const hash = await sha256Hex(apiKey);
    vi.spyOn(cryptoModule, "randomToken").mockReturnValue(apiKey);
    vi.spyOn(cryptoModule, "randomHex").mockReturnValue(existing.device.beaconId);
    const before = (await all("SELECT id FROM devices")).length;

    const errors = captureErrors();
    const res = await sendJson("POST", "/api/admin/devices", { label: "重なる 1 号機" }, cookie);
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: "internal_server_error" });
    expect(errors.spy).toHaveBeenCalledWith("デバイスの登録に失敗しました", expect.any(String));
    for (const logged of [...errors.texts(), text]) {
      expect(logged).not.toContain(apiKey);
      expect(logged).not.toContain(hash);
    }
    // 一意の索引に当たったことが、元の例外のメッセージから分かる
    expect(errors.texts().join("\n")).toMatch(/UNIQUE/);
    expect((await all("SELECT id FROM devices")).length).toBe(before);
    expect(await all("SELECT id FROM devices WHERE api_key_hash = ?", hash)).toEqual([]);
  });
});

describe("POST /api/device/encounters（記録）", () => {
  test("記録すると recorded と相手の表示名を返し、ID の順の 2 人で 1 行入る。ポイントは付かない", async () => {
    const { a, b, da, db } = await pair();
    const res = await sendEncounter(da.apiKey, {
      peerBeaconId: db.device.beaconId,
      ageSec: 12,
      rssi: -48,
      durationSec: 3,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: "recorded", peerName: "もも" });

    const [row] = await all<Record<string, unknown>>(
      "SELECT * FROM encounters WHERE observer_device_id = ?",
      da.device.id,
    );
    const [low, high] = [a.user.id, b.user.id].sort();
    expect(row).toMatchObject({
      user_low_id: low,
      user_high_id: high,
      observer_device_id: da.device.id,
      peer_device_id: db.device.id,
      rssi: -48,
      duration_sec: 3,
      granted_at: null,
      cancelled_at: null,
    });
    // 会った時刻は 受け取った時刻 − ageSec
    expect(Date.parse(row?.received_at as string) - Date.parse(row?.met_at as string)).toBe(12_000);
    const entries = await all(
      "SELECT id FROM point_entries WHERE user_id IN (?, ?)",
      a.user.id,
      b.user.id,
    );
    expect(entries).toEqual([]);
  });

  test("相手の表示名が無ければ GitHub のユーザー名を返す。rssi と durationSec は省ける", async () => {
    const { a, b, da, db } = await pair();
    const res = await sendEncounter(db.apiKey, { peerBeaconId: da.device.beaconId, ageSec: 0 });
    expect(await res.json()).toEqual({
      ok: true,
      result: "recorded",
      peerName: a.user.githubUsername,
    });
    const [row] = await encountersOf(a.user.id, b.user.id);
    expect(row).toBeDefined();
  });

  test("同じ日の 2 通目は、どちらのデバイスからでも duplicate で、行は増えない（送り直しも同じ）", async () => {
    const { a, b, da, db } = await pair();
    await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    // 記録は成功したが返事が届かなかった想定で、同じ報告をもう一度送る
    const resend = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    expect(await resend.json()).toEqual({ ok: true, result: "duplicate", peerName: "もも" });
    const reverse = await sendEncounter(db.apiKey, { peerBeaconId: da.device.beaconId, ageSec: 5 });
    expect(await reverse.json()).toEqual({
      ok: true,
      result: "duplicate",
      peerName: a.user.githubUsername,
    });
    expect(await encountersOf(a.user.id, b.user.id)).toHaveLength(1);
  });

  test("取り消したあとの送り直しは、同じ日でも新しい行になる", async () => {
    const { admin, a, b, da, db } = await pair();
    await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    const [first] = await encountersOf(a.user.id, b.user.id);
    expect((await post(`/api/admin/encounters/${first?.id}/cancel`, admin.cookie)).status).toBe(
      200,
    );
    const res = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    expect(await res.json()).toEqual({ ok: true, result: "recorded", peerName: "もも" });
    const rows = await encountersOf(a.user.id, b.user.id);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.cancelled_at === null)).toHaveLength(1);
  });

  test("日付が変わる直前に会って、変わったあとに送った出会いは、会った日（日本時間）の行になる", async () => {
    const { a, b, da, db } = await pair();
    // 日本時間 2026-12-20 0:00:05 に受け取り、10 秒前（2026-12-19 23:59:55）に会った
    freezeTime("2026-12-19T15:00:05.000Z");
    await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 10 });
    const [row] = await encountersOf(a.user.id, b.user.id);
    expect(row).toMatchObject({
      met_on: "2026-12-19",
      met_at: "2026-12-19T14:59:55.000Z",
      received_at: "2026-12-19T15:00:05.000Z",
    });
    // 日付が変わってから会った分は、別の日の行として入る
    const next = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    expect(((await next.json()) as { result: string }).result).toBe("recorded");
    expect((await encountersOf(a.user.id, b.user.id)).map((r) => r.met_on)).toEqual([
      "2026-12-19",
      "2026-12-20",
    ]);
  });

  test("設計書の『残る穴』のとおり、日本時間の 0 時をまたいで 2 台が別々に報告すると、別の日の 2 行になる", async () => {
    // 設計書の『残る穴』のとおり: 2 台は別々に判定するので、会った時刻が数秒ずれて 0 時をまたぐと、
    // 同じ 2 人でも別の日の出会いとして 2 行入る（運営が一覧で見て片方を取り消す）。受け入れた動きとして記録する
    const { a, b, da, db } = await pair();
    // 日本時間 2026-12-20 0:00:05 に 2 通とも受け取る。a のデバイスは 7 秒前（23:59:58）、b のデバイスは 4 秒前（0:00:01）に会った
    freezeTime("2026-12-19T15:00:05.000Z");
    const first = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 7 });
    const second = await sendEncounter(db.apiKey, { peerBeaconId: da.device.beaconId, ageSec: 4 });
    expect(((await first.json()) as { result: string }).result).toBe("recorded");
    expect(((await second.json()) as { result: string }).result).toBe("recorded");
    const rows = (await encountersOf(a.user.id, b.user.id)).map((r) => [r.met_on, r.met_at]).sort();
    expect(rows).toEqual([
      ["2026-12-19", "2026-12-19T14:59:58.000Z"],
      ["2026-12-20", "2026-12-19T15:00:01.000Z"],
    ]);
  });

  test("知らない相手は ignored / unknown_peer で、peerName を返さない", async () => {
    const { da } = await pair();
    const res = await sendEncounter(da.apiKey, { peerBeaconId: "000000000000", ageSec: 0 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, result: "ignored", reason: "unknown_peer" });
  });

  test("自分自身は ignored / self", async () => {
    const { da } = await pair();
    const res = await sendEncounter(da.apiKey, { peerBeaconId: da.device.beaconId, ageSec: 0 });
    expect(await res.json()).toEqual({ ok: true, result: "ignored", reason: "self" });
  });

  test("相手のデバイスが無効なら peer_disabled、持ち主がいなければ peer_no_owner", async () => {
    const { admin, da, db } = await pair();
    await post(`/api/admin/devices/${db.device.id}/disable`, admin.cookie);
    const r1 = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    expect(await r1.json()).toEqual({ ok: true, result: "ignored", reason: "peer_disabled" });

    const unowned = await registerDevice(admin.cookie);
    const r2 = await sendEncounter(da.apiKey, { peerBeaconId: unowned.device.beaconId, ageSec: 0 });
    expect(await r2.json()).toEqual({ ok: true, result: "ignored", reason: "peer_no_owner" });
  });

  test("送ってきたデバイスに持ち主がいなければ、相手の状態にかかわらず no_owner", async () => {
    const admin = await loginAsAdmin();
    const { db } = await pair();
    const unowned = await registerDevice(admin.cookie);
    for (const peerBeaconId of [db.device.beaconId, "000000000000", unowned.device.beaconId]) {
      const res = await sendEncounter(unowned.apiKey, { peerBeaconId, ageSec: 0 });
      expect(await res.json()).toEqual({ ok: true, result: "ignored", reason: "no_owner" });
    }
  });

  test("持ち主が無効化されたメンバーでも記録する", async () => {
    const { a, b, da, db } = await pair();
    await run("UPDATE users SET disabled_at = ? WHERE id = ?", new Date().toISOString(), b.user.id);
    const res = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    expect(((await res.json()) as { result: string }).result).toBe("recorded");
    expect(await encountersOf(a.user.id, b.user.id)).toHaveLength(1);
  });
});

describe("記録と運営の操作が重なったとき", () => {
  test("認証のあとに無効にされたデバイスの記録は入らず、device_disabled になる", async () => {
    const { admin, a, b, da, db } = await pair();
    // 鍵の確認を通ったあと、記録の文が流れる前に無効にされた状態を作る
    await post(`/api/admin/devices/${da.device.id}/disable`, admin.cookie);
    const outcome = await recordEncounter(env.DB, {
      observerDeviceId: da.device.id,
      peerBeaconId: db.device.beaconId,
      ageSec: 0,
      now: new Date(),
    });
    expect(outcome).toEqual({ kind: "device_disabled" });
    expect(await encountersOf(a.user.id, b.user.id)).toEqual([]);
  });

  test("記録 → 無効化 の順なら、記録は残る", async () => {
    const { admin, a, b, da, db } = await pair();
    await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    await post(`/api/admin/devices/${da.device.id}/disable`, admin.cookie);
    expect(await encountersOf(a.user.id, b.user.id)).toHaveLength(1);
  });

  test("持ち主の付け替え → 記録 の順なら、新しい持ち主の出会いになる", async () => {
    const { admin, a, b, da, db } = await pair();
    const c = await loginAsMember();
    await assignDevice(da.device.id, null, admin.cookie);
    await assignDevice(da.device.id, c.user.id, admin.cookie);
    await recordEncounter(env.DB, {
      observerDeviceId: da.device.id,
      peerBeaconId: db.device.beaconId,
      ageSec: 0,
      now: new Date(),
    });
    expect(await encountersOf(a.user.id, b.user.id)).toEqual([]);
    expect(await encountersOf(c.user.id, b.user.id)).toHaveLength(1);
  });

  test("記録 → 持ち主の付け替え の順なら、古い持ち主の出会いのまま残る", async () => {
    const { admin, a, b, da, db } = await pair();
    const c = await loginAsMember();
    await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
    await assignDevice(da.device.id, null, admin.cookie);
    await assignDevice(da.device.id, c.user.id, admin.cookie);
    expect(await encountersOf(a.user.id, b.user.id)).toHaveLength(1);
    expect(await encountersOf(c.user.id, b.user.id)).toEqual([]);
  });

  test("2 台が同時に送っても、行は 1 つだけ", async () => {
    const { a, b, da, db } = await pair();
    const results = await Promise.all([
      sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 }),
      sendEncounter(db.apiKey, { peerBeaconId: da.device.beaconId, ageSec: 0 }),
    ]);
    const kinds = (
      await Promise.all(results.map(async (r) => ((await r.json()) as { result: string }).result))
    ).sort();
    expect(kinds).toEqual(["duplicate", "recorded"]);
    expect(await encountersOf(a.user.id, b.user.id)).toHaveLength(1);
  });
});
