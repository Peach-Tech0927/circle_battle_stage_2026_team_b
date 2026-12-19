import {
  type AdminDevice,
  type AdminDeviceError,
  adminCreateDeviceResponseSchema,
  adminDeviceActionResponseSchema,
  adminDevicesResponseSchema,
  assignDeviceSchema,
  createDeviceSchema,
} from "@app/shared";
import { type SQL, and, asc, eq, exists, isNull, sql } from "drizzle-orm";
import { type DrizzleD1Database, drizzle } from "drizzle-orm/d1";
import { Hono } from "hono";
import { randomHex, randomToken, sha256Hex } from "../auth/crypto";
import { jsonBodyLimit } from "../body-limit";
import { devices, users } from "../db/schema";
import type { AppEnv } from "../env";
import { jsonInput } from "../json-input";
import { dbFailureSummary } from "./device-routes";
import { isUniqueError } from "../tasks/admin-approval-routes";

// 運営のデバイスの管理（/api/admin/devices）。登録・割り当て・無効化・有効に戻す。
// 書き込みは、メンバーの無効化（users/admin-member-routes.ts）と同じく「いまの状態がこれなら変える」条件付きの 1 文で書き、
// 0 件だったら同じ batch の読み取りで理由を調べる。「1 人 1 台」は一意の索引で守り、その違反を already_has_device に直す。

type Db = DrizzleD1Database;

/**
 * 運営が見るデバイスの列。鍵のハッシュは選ばない。持ち主は公開してよい項目だけ。
 * batch では列名で値を受け取るので、devices と users で同じ名前になる列（id）は別名にする
 */
const deviceColumns = {
  id: devices.id,
  label: devices.label,
  beaconId: devices.beaconId,
  status: devices.status,
  createdAt: devices.createdAt,
  updatedAt: devices.updatedAt,
  ownerId: sql<string | null>`${users.id}`.as("owner_id"),
  ownerGithubUsername: users.githubUsername,
  ownerName: users.name,
  ownerAvatarUrl: users.avatarUrl,
};

/** デバイスと今の持ち主を読む。持ち主がいなければ owner の列は null */
const selectDevices = (db: Db, where?: SQL) =>
  db
    .select(deviceColumns)
    .from(devices)
    .leftJoin(users, eq(users.id, devices.userId))
    .where(where)
    .orderBy(asc(devices.createdAt), asc(devices.id));

type DeviceSelectRow = {
  id: string;
  label: string;
  beaconId: string;
  status: AdminDevice["status"];
  createdAt: string;
  updatedAt: string;
  ownerId: string | null;
  ownerGithubUsername: string | null;
  ownerName: string | null;
  ownerAvatarUrl: string | null;
};

/** 読んだ行を応答の形にする。左結合の列が空なら持ち主なし */
function toAdminDevice(row: DeviceSelectRow): AdminDevice {
  const { ownerId, ownerGithubUsername, ownerName, ownerAvatarUrl, ...device } = row;
  return {
    ...device,
    owner:
      ownerId !== null && ownerGithubUsername !== null
        ? {
            id: ownerId,
            githubUsername: ownerGithubUsername,
            name: ownerName,
            avatarUrl: ownerAvatarUrl,
          }
        : null,
  };
}

type Failure = { status: 404 | 409; error: AdminDeviceError | "not_found" };

export const adminDeviceRoutes = new Hono<AppEnv>()

  // 全部のデバイスを登録した順に返す。鍵とそのハッシュは返さない
  .get("/", async (c) => {
    const rows = await selectDevices(drizzle(c.env.DB));
    return c.json(adminDevicesResponseSchema.parse({ items: rows.map(toAdminDevice) }), 200);
  })

  // 登録。beacon_id と鍵をサーバーが作り、鍵はこの応答で 1 回だけ返す（DB にはハッシュだけを置く）
  .post("/", jsonBodyLimit, jsonInput(createDeviceSchema), async (c) => {
    const { label } = c.req.valid("json");
    const apiKey = randomToken();
    const now = new Date().toISOString();
    // beacon_id は 48 ビットの乱数なので、登録する台数では重ならないとみなし、重なったら作り直さず 500 にする
    // （beacon_id の一意の索引が止めるので、同じ ID のデバイスが 2 台できることはない）
    const inserted = await drizzle(c.env.DB)
      .insert(devices)
      .values({
        id: crypto.randomUUID(),
        label,
        beaconId: randomHex(6),
        apiKeyHash: await sha256Hex(apiKey),
        userId: null,
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .returning({
        id: devices.id,
        label: devices.label,
        beaconId: devices.beaconId,
        status: devices.status,
        createdAt: devices.createdAt,
        updatedAt: devices.updatedAt,
      })
      .catch((error: unknown) => {
        // 挿入する値に鍵のハッシュが入っているので、例外をそのままログに出さない（dbFailureSummary のコメントを参照）
        console.error("デバイスの登録に失敗しました", dbFailureSummary(error));
        return null;
      });
    const device = inserted?.[0];
    if (!device) return c.json({ ok: false, error: "internal_server_error" }, 500);
    // 鍵が入った応答を、ブラウザや途中の経路に残さない
    c.header("Cache-Control", "no-store");
    return c.json(
      adminCreateDeviceResponseSchema.parse({
        ok: true,
        device: { ...device, owner: null },
        apiKey,
      }),
      201,
    );
  })

  // 持ち主を割り当てる・外す（userId が null なら外す）。無効なデバイスにも割り当てられる
  .post("/:deviceId/assign", jsonBodyLimit, jsonInput(assignDeviceSchema), async (c) => {
    const deviceId = c.req.param("deviceId");
    const { userId } = c.req.valid("json");
    const now = new Date().toISOString();
    const db = drizzle(c.env.DB);

    try {
      if (userId === null) {
        const [updated, [device]] = await db.batch([
          db
            .update(devices)
            .set({ userId: null, updatedAt: now })
            .where(eq(devices.id, deviceId))
            .returning({ id: devices.id }),
          selectDevices(db, eq(devices.id, deviceId)),
        ]);
        if (updated.length === 0 || !device) return c.json({ ok: false, error: "not_found" }, 404);
        return c.json(
          adminDeviceActionResponseSchema.parse({ ok: true, device: toAdminDevice(device) }),
          200,
        );
      }

      const [updated, [device], [member]] = await db.batch([
        // 割り当てるメンバーがいて無効でないときだけ変える。無効化と割り当てが重なっても、無効な人には割り当たらない
        db
          .update(devices)
          .set({ userId, updatedAt: now })
          .where(
            and(
              eq(devices.id, deviceId),
              exists(
                db
                  .select({ id: users.id })
                  .from(users)
                  .where(and(eq(users.id, userId), isNull(users.disabledAt))),
              ),
            ),
          )
          .returning({ id: devices.id }),
        selectDevices(db, eq(devices.id, deviceId)),
        // 0 件だったときの理由を見分けるための、メンバーの状態
        db
          .select({ disabledAt: users.disabledAt })
          .from(users)
          .where(eq(users.id, userId))
          .limit(1),
      ]);
      if (updated.length > 0 && device) {
        return c.json(
          adminDeviceActionResponseSchema.parse({ ok: true, device: toAdminDevice(device) }),
          200,
        );
      }
      const failure: Failure = !device
        ? { status: 404, error: "not_found" }
        : !member
          ? { status: 404, error: "member_not_found" }
          : { status: 409, error: "member_disabled" };
      return c.json({ ok: false, error: failure.error }, failure.status);
    } catch (error) {
      // devices_user_id_unique に当たった（その人はもう別のデバイスを持っている）。batch ごと取り消されている
      if (isUniqueError(error)) return c.json({ ok: false, error: "already_has_device" }, 409);
      console.error("デバイスの割り当てに失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 無効にする。持ち主の割り当ては残す。無効のデバイスからの記録は入らず、相手としても数えない
  .post("/:deviceId/disable", async (c) => {
    const deviceId = c.req.param("deviceId");
    const db = drizzle(c.env.DB);
    try {
      const [updated, [device]] = await db.batch([
        db
          .update(devices)
          .set({ status: "disabled", updatedAt: new Date().toISOString() })
          .where(and(eq(devices.id, deviceId), eq(devices.status, "active")))
          .returning({ id: devices.id }),
        selectDevices(db, eq(devices.id, deviceId)),
      ]);
      if (!device) return c.json({ ok: false, error: "not_found" }, 404);
      if (updated.length === 0) return c.json({ ok: false, error: "already_disabled" }, 409);
      return c.json(
        adminDeviceActionResponseSchema.parse({ ok: true, device: toAdminDevice(device) }),
        200,
      );
    } catch (error) {
      console.error("デバイスの無効化に失敗しました", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  })

  // 有効に戻す。デモの最中の押し間違いを戻せるよう、メンバーの無効化と同じく対にしている
  .post("/:deviceId/enable", async (c) => {
    const deviceId = c.req.param("deviceId");
    const db = drizzle(c.env.DB);
    try {
      const [updated, [device]] = await db.batch([
        db
          .update(devices)
          .set({ status: "active", updatedAt: new Date().toISOString() })
          .where(and(eq(devices.id, deviceId), eq(devices.status, "disabled")))
          .returning({ id: devices.id }),
        selectDevices(db, eq(devices.id, deviceId)),
      ]);
      if (!device) return c.json({ ok: false, error: "not_found" }, 404);
      if (updated.length === 0) return c.json({ ok: false, error: "not_disabled" }, 409);
      return c.json(
        adminDeviceActionResponseSchema.parse({ ok: true, device: toAdminDevice(device) }),
        200,
      );
    } catch (error) {
      console.error("デバイスを有効に戻せませんでした", error);
      return c.json({ ok: false, error: "internal_server_error" }, 500);
    }
  });
