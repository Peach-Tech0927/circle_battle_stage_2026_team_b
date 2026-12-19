import { env } from "cloudflare:workers";
import {
  ENCOUNTER_POINTS,
  adminEncounterCancelResponseSchema,
  adminEncounterGrantResponseSchema,
  adminEncountersResponseSchema,
  encounterGrantsResponseSchema,
  myHistoryResponseSchema,
  mySummaryResponseSchema,
  notificationListResponseSchema,
  rankingResponseSchema,
  unreadCountResponseSchema,
  timelineResponseSchema,
  userProfileResponseSchema,
} from "@app/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  INSERT_GRANT_NOTIFICATIONS_SQL,
  MARK_GRANTED_SQL,
  insertGrantSql,
} from "../src/encounters/grant";
import { PENDING_COUNT_SQL } from "../src/encounters/queries";
import {
  all,
  assignDevice,
  insertEncounterRow,
  post,
  registerDevice,
  run,
  sendEncounter,
} from "./encounter-helpers";
import { login, loginAsAdmin, loginAsMember, send } from "./helpers";
import { freezeTime } from "./points-helpers";

// 運営の出会いの一覧・付与・取り消し（/api/admin/encounters）と、メンバーのお祝い（/api/me/encounter-grants）。
// 付与は「未付与の出会いの全部」が対象で、同じファイルのテストは DB を共有するので、
// 各テストの最初に付与を 1 回押して、前のテストの未付与を片付けてから始める。

afterEach(() => vi.useRealTimers());

const missingId = "00000000-0000-4000-8000-000000000000";

let admin: Awaited<ReturnType<typeof loginAsAdmin>>;
beforeEach(async () => {
  admin = await loginAsAdmin();
  await grant();
});

async function grant(cookie = admin.cookie) {
  const res = await post("/api/admin/encounters/grant", cookie);
  expect(res.status).toBe(200);
  return adminEncounterGrantResponseSchema.parse(await res.json()).grantedCount;
}

const cancel = (encounterId: string, cookie = admin.cookie) =>
  post(`/api/admin/encounters/${encounterId}/cancel`, cookie);

/** その出会いの台帳の行 */
const entriesOf = (encounterId: string) =>
  all<{
    id: string;
    user_id: string;
    points: number;
    reason: string;
    progress_id: string | null;
    reverses_entry_id: string | null;
    task_title: string;
    dedupe_key: string;
    created_by: string | null;
    created_at: string;
  }>("SELECT * FROM point_entries WHERE encounter_id = ? ORDER BY reason, user_id", encounterId);

const encounterRow = async (id: string) =>
  (
    await all<{
      granted_at: string | null;
      granted_by: string | null;
      cancelled_at: string | null;
    }>("SELECT granted_at, granted_by, cancelled_at FROM encounters WHERE id = ?", id)
  )[0];

const sumOf = async (userId: string) =>
  (
    await all<{ s: number | null }>(
      "SELECT sum(points) AS s FROM point_entries WHERE user_id = ?",
      userId,
    )
  )[0]?.s ?? 0;

/** その人あての、出会いの付与の通知 */
const grantNotificationsOf = (userId: string) =>
  all<{
    id: string;
    kind: string;
    recipient_id: string;
    task_id: string | null;
    title: string;
    body: string | null;
    points: number | null;
    created_by: string | null;
    created_at: string;
    updated_at: string;
  }>(
    "SELECT * FROM notifications WHERE recipient_id = ? AND kind = 'encounter_granted' ORDER BY seq",
    userId,
  );

describe("GET /api/admin/encounters（一覧）", () => {
  test("未ログインは 401、メンバーは 403", async () => {
    expect((await send("GET", "/api/admin/encounters")).status).toBe(401);
    const { cookie } = await loginAsMember();
    expect((await send("GET", "/api/admin/encounters", cookie)).status).toBe(403);
  });

  test("新しい順に、2 人・状態・電波の強さを返し、最初のページだけに未付与の件数を入れる", async () => {
    const a = await login({ name: "もも" });
    const b = await loginAsMember();
    const c = await loginAsMember();
    const base = Date.now() + 60 * 60 * 1000; // 前のテストの行より新しくする
    const at = (min: number) => new Date(base + min * 60_000).toISOString();
    const pending = await insertEncounterRow(a.user.id, b.user.id, { metAt: at(3) });
    const granted = await insertEncounterRow(a.user.id, c.user.id, { metAt: at(2) });
    await grant();
    const cancelled = await insertEncounterRow(b.user.id, c.user.id, { metAt: at(1) });
    await cancel(cancelled);
    const pending2 = await insertEncounterRow(a.user.id, b.user.id, {
      metAt: at(4),
      metOn: "2099-01-01",
    });

    const res = await send("GET", "/api/admin/encounters", admin.cookie);
    expect(res.status).toBe(200);
    const body = adminEncountersResponseSchema.parse(await res.json());
    expect(body.pendingCount).toBe(1);
    expect(body.items.slice(0, 4).map((e) => [e.id, e.status])).toEqual([
      [pending2, "pending"],
      [pending, "granted"],
      [granted, "granted"],
      [cancelled, "cancelled"],
    ]);
    const [low, high] = [a.user, b.user].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(body.items[0]?.users.map((u) => u.id)).toEqual([low?.id, high?.id]);
    expect(body.items[0]?.users.find((u) => u.id === a.user.id)).toEqual({
      id: a.user.id,
      githubUsername: a.user.githubUsername,
      name: "もも",
      avatarUrl: null,
    });
    expect(body.items[0]).not.toHaveProperty("users.0.isAdmin");
  });

  test("50 件ずつ返し、続きはカーソルで取れる。続きのページの未付与の件数は null", async () => {
    const a = await loginAsMember();
    const base = Date.now() + 2 * 60 * 60 * 1000;
    const ids: string[] = [];
    for (let i = 0; i < 52; i++) {
      const peer = await loginAsMember();
      ids.push(
        await insertEncounterRow(a.user.id, peer.user.id, {
          metAt: new Date(base + i * 1000).toISOString(),
        }),
      );
    }
    const first = adminEncountersResponseSchema.parse(
      await (await send("GET", "/api/admin/encounters", admin.cookie)).json(),
    );
    expect(first.items).toHaveLength(50);
    expect(first.items[0]?.id).toBe(ids[51]);
    expect(first.pendingCount).toBe(52);
    expect(first.nextCursor).not.toBeNull();
    const second = adminEncountersResponseSchema.parse(
      await (
        await send(
          "GET",
          `/api/admin/encounters?cursor=${encodeURIComponent(first.nextCursor ?? "")}`,
          admin.cookie,
        )
      ).json(),
    );
    expect(second.pendingCount).toBeNull();
    expect(second.items.slice(0, 2).map((e) => e.id)).toEqual([ids[1], ids[0]]);
  });

  test("不正なカーソルは 400 invalid_cursor", async () => {
    const res = await send("GET", "/api/admin/encounters?cursor=abc", admin.cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_cursor" });
  });
});

describe("POST /api/admin/encounters/grant（付与）", () => {
  test("未ログインは 401、メンバーは 403 で、何も付かない", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    expect((await post("/api/admin/encounters/grant")).status).toBe(401);
    expect((await post("/api/admin/encounters/grant", a.cookie)).status).toBe(403);
    expect(await entriesOf(id)).toEqual([]);
  });

  test("2 人に 10 ポイントずつ付き、タイトルは付与した時点の相手の表示名。2 回押しても 1 回分", async () => {
    const a = await login({ name: "もも" });
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    expect(await grant()).toBe(1);
    expect(await grant()).toBe(0);

    const entries = await entriesOf(id);
    expect(entries).toHaveLength(2);
    const ofA = entries.find((e) => e.user_id === a.user.id);
    const ofB = entries.find((e) => e.user_id === b.user.id);
    expect(ofA).toMatchObject({
      points: ENCOUNTER_POINTS,
      reason: "encounter",
      progress_id: null,
      reverses_entry_id: null,
      task_title: `${b.user.githubUsername} さんと会った`,
      dedupe_key: `encounter:${id}:${a.user.id}`,
      created_by: admin.user.id,
    });
    expect(ofB).toMatchObject({
      points: ENCOUNTER_POINTS,
      task_title: "もも さんと会った",
      dedupe_key: `encounter:${id}:${b.user.id}`,
    });
    // 3 つとも同じ時刻（ボタンを押した時刻）
    const row = await encounterRow(id);
    expect(row?.granted_at).toBe(ofA?.created_at);
    expect(ofB?.created_at).toBe(ofA?.created_at);
    expect(row?.granted_by).toBe(admin.user.id);
    // 台帳の行の ID はカーソルに使える形
    expect(ofA?.id).toMatch(/^[0-9a-f]{32}$/);

    // あとで相手が名前を変えても、履歴の表示は変わらない
    await run("UPDATE users SET name = 'りんご' WHERE id = ?", b.user.id);
    expect((await entriesOf(id)).find((e) => e.user_id === a.user.id)?.task_title).toBe(
      `${b.user.githubUsername} さんと会った`,
    );
  });

  test("日付に関係なく未付与を全部処理し、取り消した出会いと無効化された相手の扱いは設計どおり", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const c = await loginAsMember();
    const old = await insertEncounterRow(a.user.id, b.user.id, { metOn: "2026-01-01" });
    const today = await insertEncounterRow(a.user.id, b.user.id);
    const cancelled = await insertEncounterRow(a.user.id, c.user.id);
    await cancel(cancelled);
    // 相手が無効化されたメンバーでも、2 人とも付与する
    await run("UPDATE users SET disabled_at = ? WHERE id = ?", new Date().toISOString(), b.user.id);

    expect(await grant()).toBe(2);
    expect(await entriesOf(old)).toHaveLength(2);
    expect(await entriesOf(today)).toHaveLength(2);
    expect(await entriesOf(cancelled)).toEqual([]);
    expect(await sumOf(b.user.id)).toBe(2 * ENCOUNTER_POINTS);
  });

  test("相手の表示名が空白だけなら、タイトルは GitHub のユーザー名で「◯◯ さんと会った」", async () => {
    const a = await loginAsMember();
    const b = await login({ name: "   " });
    const id = await insertEncounterRow(a.user.id, b.user.id);
    expect(await grant()).toBe(1);
    expect((await entriesOf(id)).find((e) => e.user_id === a.user.id)?.task_title).toBe(
      `${b.user.githubUsername} さんと会った`,
    );
  });

  test("0 件でも 200 で、件数 0 を返す", async () => {
    expect(await grant()).toBe(0);
  });

  test("台帳に同じ dedupe_key の行があれば 500 で、何も変わらない", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    // 「granted_at が空なのに台帳に行がある」食い違いを作る
    await run(
      `INSERT INTO point_entries (id, user_id, points, reason, encounter_id, task_title, dedupe_key, created_at)
       VALUES (?, ?, 10, 'encounter', ?, 'x', ?, ?)`,
      crypto.randomUUID(),
      a.user.id,
      id,
      `encounter:${id}:${a.user.id}`,
      new Date().toISOString(),
    );
    const res = await post("/api/admin/encounters/grant", admin.cookie);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "internal_server_error" });
    expect(await entriesOf(id)).toHaveLength(1);
    expect((await encounterRow(id))?.granted_at).toBeNull();
    // 後片付け。ほかのテストの付与を止めないよう、この出会いを取り消しておく
    await run("DELETE FROM point_entries WHERE encounter_id = ?", id);
    await cancel(id);
  });

  test("みんなの獲得・ほかの人の獲得履歴・ランキングに反映される", async () => {
    const a = await login({ name: "もも" });
    const b = await loginAsMember();
    await insertEncounterRow(a.user.id, b.user.id);
    await grant();

    const timeline = timelineResponseSchema.parse(
      await (await send("GET", "/api/timeline", b.cookie)).json(),
    );
    const row = timeline.items.find((item) => item.user.id === b.user.id);
    expect(row).toMatchObject({
      reason: "encounter",
      taskTitle: "もも さんと会った",
      points: ENCOUNTER_POINTS,
    });

    const profile = userProfileResponseSchema.parse(
      await (await send("GET", `/api/users/${a.user.id}`, b.cookie)).json(),
    );
    expect(profile.history.items[0]).toMatchObject({
      reason: "encounter",
      taskTitle: `${b.user.githubUsername} さんと会った`,
    });
    expect(profile.totalPoints).toBe(ENCOUNTER_POINTS);

    const ranking = rankingResponseSchema.parse(
      await (await send("GET", "/api/ranking?period=total", a.cookie)).json(),
    );
    expect(ranking.me.points).toBe(ENCOUNTER_POINTS);
  });
});

describe("POST /api/admin/encounters/:encounterId/cancel（取り消し）", () => {
  test("未付与なら台帳は動かず、取り消し済みになる。2 回目は 409 already_cancelled", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    const res = await cancel(id);
    expect(res.status).toBe(200);
    const body = adminEncounterCancelResponseSchema.parse(await res.json());
    expect(body.encounter).toMatchObject({ id, status: "cancelled", grantedAt: null });
    expect(await entriesOf(id)).toEqual([]);
    expect((await all("SELECT cancelled_by FROM encounters WHERE id = ?", id))[0]).toEqual({
      cancelled_by: admin.user.id,
    });

    const again = await cancel(id);
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ ok: false, error: "already_cancelled" });
  });

  test("付与済みなら、2 人からちょうど戻す。取り消しの行は元の行から写す", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await grant();
    expect(await sumOf(a.user.id)).toBe(ENCOUNTER_POINTS);

    const res = await cancel(id);
    expect(res.status).toBe(200);
    expect(adminEncounterCancelResponseSchema.parse(await res.json()).encounter.status).toBe(
      "cancelled",
    );
    const entries = await entriesOf(id);
    const grants = entries.filter((e) => e.reason === "encounter");
    const reversals = entries.filter((e) => e.reason === "reversal");
    expect(reversals).toHaveLength(2);
    for (const g of grants) {
      expect(reversals.find((r) => r.reverses_entry_id === g.id)).toMatchObject({
        user_id: g.user_id,
        points: -ENCOUNTER_POINTS,
        progress_id: null,
        task_title: g.task_title,
        dedupe_key: `reverse:${g.id}`,
        created_by: admin.user.id,
      });
    }
    expect(await sumOf(a.user.id)).toBe(0);
    expect(await sumOf(b.user.id)).toBe(0);
    // 取り消された付与は、みんなの獲得に出ない
    const timeline = timelineResponseSchema.parse(
      await (await send("GET", "/api/timeline", a.cookie)).json(),
    );
    expect(timeline.items.some((item) => grants.some((g) => g.id === item.id))).toBe(false);
  });

  test("ない出会いは 404、メンバーは 403", async () => {
    const res = await cancel(missingId);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    const member = await loginAsMember();
    expect((await cancel(missingId, member.cookie)).status).toBe(403);
  });
});

describe("既存の台帳の API との関係", () => {
  test("出会いの付与の行は、タスクの承認の取り消し API では取り消せない（409 not_reversible で台帳は変わらない）", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await grant();
    const [entry] = await entriesOf(id);
    const res = await post(`/api/admin/point-entries/${entry?.id}/reverse`, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "not_reversible" });
    expect(await entriesOf(id)).toHaveLength(2);
  });

  test("マイページには、出会いの付与と、その取り消しの行が並ぶ", async () => {
    const a = await loginAsMember();
    const b = await login({ name: "もも" });
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await grant();
    await cancel(id);
    const res = await send("GET", "/api/me/summary", a.cookie);
    expect(res.status).toBe(200);
    const summary = mySummaryResponseSchema.parse(await res.json());
    const grantRow = summary.history.items.find((item) => item.reason === "encounter");
    expect(grantRow).toMatchObject({
      taskTitle: "もも さんと会った",
      points: 10,
      reversed: true,
      reversedReason: null,
    });
    // 取り消しの行は、取り消した付与が出会いだったことを持つ（付与の行が別のページにあっても、画面が言い方を決められる）
    expect(summary.history.items.find((item) => item.reason === "reversal")).toMatchObject({
      points: -10,
      reversesEntryId: grantRow?.id,
      reversedReason: "encounter",
    });
    expect(summary.totalPoints).toBe(0);

    // 続きの API（batch を通らない読み方）でも同じ値を返す
    const history = await send(
      "GET",
      `/api/me/history?cursor=${encodeURIComponent("9999-12-31T00:00:00.000Z_z")}`,
      a.cookie,
    );
    expect(history.status).toBe(200);
    const items = myHistoryResponseSchema.parse(await history.json()).items;
    expect(items.find((item) => item.reason === "reversal")?.reversedReason).toBe("encounter");
    expect(items.find((item) => item.reason === "encounter")?.reversedReason).toBeNull();
  });
});

describe("付与と取り消しが重なったとき", () => {
  /** その出会いの台帳の合計（取り消した出会いなら 0 のはず） */
  const totalOf = async (id: string) => (await entriesOf(id)).reduce((s, e) => s + e.points, 0);

  test("付与 → 取り消し の順なら、マイナスの行で戻る", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await grant();
    await cancel(id);
    expect(await entriesOf(id)).toHaveLength(4);
    expect(await totalOf(id)).toBe(0);
  });

  test("取り消し → 付与 の順なら、付与は素通りする", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await cancel(id);
    expect(await grant()).toBe(0);
    expect(await entriesOf(id)).toEqual([]);
  });

  test("付与と取り消しを同時に押しても、戻し忘れが無い", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    const [g, c] = await Promise.all([
      post("/api/admin/encounters/grant", admin.cookie),
      cancel(id),
    ]);
    expect([g.status, c.status]).toEqual([200, 200]);
    expect(await totalOf(id)).toBe(0);
    expect((await encounterRow(id))?.cancelled_at).not.toBeNull();
  });

  test("付与 → 取り消し → 同じ日に同じ 2 人を記録し直し → 付与 なら、新しい行にだけ付き、2 人とも 1 回分になる", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const da = await registerDevice(admin.cookie);
    const db = await registerDevice(admin.cookie);
    expect((await assignDevice(da.device.id, a.user.id, admin.cookie)).status).toBe(200);
    expect((await assignDevice(db.device.id, b.user.id, admin.cookie)).status).toBe(200);
    const record = async () => {
      const res = await sendEncounter(da.apiKey, { peerBeaconId: db.device.beaconId, ageSec: 0 });
      expect(((await res.json()) as { result: string }).result).toBe("recorded");
      const rows = await all<{ id: string; met_on: string }>(
        "SELECT id, met_on FROM encounters WHERE observer_device_id = ? AND cancelled_at IS NULL",
        da.device.id,
      );
      expect(rows).toHaveLength(1);
      return rows[0] as { id: string; met_on: string };
    };

    const old = await record();
    expect(await grant()).toBe(1);
    expect((await cancel(old.id)).status).toBe(200);
    const oldEntries = await entriesOf(old.id);
    expect(oldEntries).toHaveLength(4);

    const fresh = await record();
    expect(fresh.id).not.toBe(old.id);
    expect(fresh.met_on).toBe(old.met_on);
    expect(await grant()).toBe(1);

    // 取り消した行の台帳の行は、増えも減りもしない
    expect(await entriesOf(old.id)).toEqual(oldEntries);
    const freshEntries = await entriesOf(fresh.id);
    expect(freshEntries.map((e) => [e.user_id, e.points, e.reason]).sort()).toEqual(
      [
        [a.user.id, ENCOUNTER_POINTS, "encounter"],
        [b.user.id, ENCOUNTER_POINTS, "encounter"],
      ].sort(),
    );
    expect(await sumOf(a.user.id)).toBe(ENCOUNTER_POINTS);
    expect(await sumOf(b.user.id)).toBe(ENCOUNTER_POINTS);
  });

  test("付与を同時に 2 回押しても、1 回分しか付かない", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    const results = await Promise.all([grant(), grant()]);
    expect(results.sort()).toEqual([0, 1]);
    expect(await entriesOf(id)).toHaveLength(2);
  });

  test("取り消しを同時に 2 回押しても、戻すのは 1 回分だけ", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await grant();
    const statuses = (await Promise.all([cancel(id), cancel(id)])).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(await entriesOf(id)).toHaveLength(4);
    expect(await totalOf(id)).toBe(0);
  });
});

describe("GET /api/me/encounter-grants（お祝い）", () => {
  const read = async (cookie: string, after?: string) => {
    const res = await send(
      "GET",
      `/api/me/encounter-grants${after ? `?after=${encodeURIComponent(after)}` : ""}`,
      cookie,
    );
    expect(res.status).toBe(200);
    return encounterGrantsResponseSchema.parse(await res.json());
  };

  test("未ログインは 401、不正な after は 400 invalid_cursor", async () => {
    expect((await send("GET", "/api/me/encounter-grants")).status).toBe(401);
    const { cookie } = await loginAsMember();
    const res = await send("GET", "/api/me/encounter-grants?after=x", cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_cursor" });
  });

  test("本人の付与だけを、相手（どちらの側でも）と一緒に返す", async () => {
    const a = await loginAsMember();
    const b = await login({ name: "もも" });
    const other = await loginAsMember();
    await insertEncounterRow(a.user.id, b.user.id);
    await insertEncounterRow(other.user.id, b.user.id);
    await grant();
    const mine = await read(a.cookie);
    expect(mine.hasMore).toBe(false);
    expect(mine.items).toHaveLength(1);
    expect(mine.items[0]).toMatchObject({
      peer: { id: b.user.id, githubUsername: b.user.githubUsername, name: "もも", avatarUrl: null },
      points: ENCOUNTER_POINTS,
    });
    expect(mine.items[0]?.cursor).toBe(`${mine.items[0]?.createdAt}_${mine.items[0]?.id}`);
    const ofB = await read(b.cookie);
    expect(ofB.items.map((item) => item.peer.id).sort()).toEqual([a.user.id, other.user.id].sort());
  });

  test("同じ日時の付与が 21 件以上あっても、閉じる（after を進める）たびに残りが出て、最後は出なくなる", async () => {
    const me = await loginAsMember();
    const peers = [];
    for (let i = 0; i < 23; i++) {
      const peer = await loginAsMember();
      peers.push(peer.user.id);
      await insertEncounterRow(me.user.id, peer.user.id);
    }
    expect(await grant()).toBe(23);

    const first = await read(me.cookie);
    expect(first.items).toHaveLength(20);
    expect(first.hasMore).toBe(true);
    // 1 回のボタンで付いた行は日時が同じ
    expect(new Set(first.items.map((item) => item.createdAt)).size).toBe(1);
    // 閉じるまでは同じ行が返る
    expect((await read(me.cookie)).items.map((i) => i.id)).toEqual(first.items.map((i) => i.id));

    const second = await read(me.cookie, first.items.at(-1)?.cursor);
    expect(second.items).toHaveLength(3);
    expect(second.hasMore).toBe(false);
    const seen = [...first.items, ...second.items];
    expect(new Set(seen.map((i) => i.id)).size).toBe(23);
    expect(seen.map((i) => i.peer.id).sort()).toEqual(peers.sort());

    const last = await read(me.cookie, second.items.at(-1)?.cursor);
    expect(last).toEqual({ items: [], hasMore: false });
  });

  test("取り消した付与は出ない", async () => {
    const me = await loginAsMember();
    const b = await loginAsMember();
    const c = await loginAsMember();
    const kept = await insertEncounterRow(me.user.id, b.user.id);
    const removed = await insertEncounterRow(me.user.id, c.user.id);
    await grant();
    await cancel(removed);
    const res = await read(me.cookie);
    expect(res.items.map((i) => i.peer.id)).toEqual([b.user.id]);
    expect(kept).toBeDefined();
  });

  test("after を省くと 24 時間より前の付与は出ず、after があっても 7 日より前の付与は出ない", async () => {
    const me = await loginAsMember();
    const peers = [await loginAsMember(), await loginAsMember(), await loginAsMember()];
    // 付与の日時を、今から 25 時間前・23 時間前・8 日前にする
    const hours = [25, 23, 24 * 8];
    for (const [i, h] of hours.entries()) {
      const peer = peers[i];
      if (!peer) throw new Error("peer");
      const id = await insertEncounterRow(me.user.id, peer.user.id);
      freezeTime(new Date(Date.now() - h * 60 * 60 * 1000).toISOString());
      await grant();
      vi.useRealTimers();
      expect(await entriesOf(id)).toHaveLength(2);
    }
    const fresh = await read(me.cookie);
    expect(fresh.items.map((i) => i.peer.id)).toEqual([peers[1]?.user.id]);
    // 覚えている位置がずっと前でも、7 日より前の付与は返さない
    const fromOld = await read(me.cookie, "2000-01-01T00:00:00.000Z_0");
    expect(fromOld.items.map((i) => i.peer.id)).toEqual([peers[0]?.user.id, peers[1]?.user.id]);
  });

  test("境界: after を省くとちょうど 24 時間前は出ず 1 ミリ秒新しいものは出る。ちょうど 7 日前は出て 1 ミリ秒古いものは出ない", async () => {
    const me = await loginAsMember();
    // 読む時刻を固定する。付与の時刻はどれもこれより前なので、ログインのセッションは切れない
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const offsets = {
      day: DAY,
      dayMinus1ms: DAY - 1,
      week: 7 * DAY,
      weekPlus1ms: 7 * DAY + 1,
    };
    const peerOf: Record<string, string> = {};
    for (const [key, offset] of Object.entries(offsets)) {
      const peer = await loginAsMember();
      peerOf[key] = peer.user.id;
      const id = await insertEncounterRow(me.user.id, peer.user.id);
      const at = new Date(now - offset).toISOString();
      freezeTime(at);
      await grant();
      vi.useRealTimers();
      const entries = await entriesOf(id);
      expect(entries.map((e) => e.created_at)).toEqual([at, at]);
    }

    freezeTime(new Date(now).toISOString());
    const fresh = await read(me.cookie);
    expect(fresh.items.map((i) => i.peer.id)).toEqual([peerOf.dayMinus1ms]);
    const fromOld = await read(me.cookie, "2000-01-01T00:00:00.000Z_0");
    expect(fromOld.items.map((i) => i.peer.id)).toEqual([
      peerOf.week,
      peerOf.day,
      peerOf.dayMinus1ms,
    ]);
  });
});

describe("付与の通知（ベル）", () => {
  const unreadCount = async (cookie: string) =>
    unreadCountResponseSchema.parse(
      await (await send("GET", "/api/notifications/unread-count", cookie)).json(),
    ).count;

  test("付与した出会い 1 件につき、2 人それぞれへ 1 件ずつ作る。タイトルは付与した時点の相手の表示名、点数は付与した点数", async () => {
    const a = await login({ name: "もも" });
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    expect(await unreadCount(a.cookie)).toBe(0);
    expect(await grant()).toBe(1);

    const [ofA] = await grantNotificationsOf(a.user.id);
    const [ofB] = await grantNotificationsOf(b.user.id);
    expect(ofA).toMatchObject({
      kind: "encounter_granted",
      recipient_id: a.user.id,
      task_id: null,
      title: b.user.githubUsername,
      body: null,
      points: ENCOUNTER_POINTS,
      created_by: admin.user.id,
    });
    expect(ofB).toMatchObject({ title: "もも", points: ENCOUNTER_POINTS, task_id: null });
    // ほかの通知と同じ UUID の形。作った時刻は台帳の付与の行と同じ（ボタンを押した時刻）
    expect(ofA?.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(ofA?.id).not.toBe(ofB?.id);
    const [entry] = await entriesOf(id);
    expect(ofA?.created_at).toBe(entry?.created_at);
    expect(ofA?.updated_at).toBe(entry?.created_at);

    // ベルの未読の件数が増え、一覧に出る（タスクには結び付かない）
    expect(await unreadCount(a.cookie)).toBe(1);
    const list = notificationListResponseSchema.parse(
      await (await send("GET", "/api/notifications", a.cookie)).json(),
    );
    expect(list.items[0]).toEqual({
      id: ofA?.id,
      kind: "encounter_granted",
      title: b.user.githubUsername,
      points: ENCOUNTER_POINTS,
      taskId: null,
      createdAt: entry?.created_at,
      read: false,
    });
    // 既読にできる
    expect((await post(`/api/notifications/${ofA?.id}/read`, a.cookie)).status).toBe(200);
    expect(await unreadCount(a.cookie)).toBe(0);

    // あとで相手が名前を変えても、通知のタイトルは変わらない
    await run("UPDATE users SET name = 'りんご' WHERE id = ?", a.user.id);
    expect((await grantNotificationsOf(b.user.id))[0]?.title).toBe("もも");
  });

  test("2 回押しても、同時に 2 回押しても、通知は 1 回分だけ", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    await insertEncounterRow(a.user.id, b.user.id);
    expect((await Promise.all([grant(), grant()])).sort()).toEqual([0, 1]);
    expect(await grant()).toBe(0);
    expect(await grantNotificationsOf(a.user.id)).toHaveLength(1);
    expect(await grantNotificationsOf(b.user.id)).toHaveLength(1);
  });

  test("同じ人と何件会っていても、出会いの件数分を作る", async () => {
    const a = await loginAsMember();
    const b = await login({ name: "もも" });
    const c = await login({ name: "すもも" });
    await insertEncounterRow(a.user.id, b.user.id, { metOn: "2026-01-01" });
    await insertEncounterRow(a.user.id, b.user.id);
    await insertEncounterRow(a.user.id, c.user.id);
    expect(await grant()).toBe(3);
    expect((await grantNotificationsOf(a.user.id)).map((n) => n.title).sort()).toEqual(
      ["すもも", "もも", "もも"].sort(),
    );
    expect(await grantNotificationsOf(b.user.id)).toHaveLength(2);
    expect(await grantNotificationsOf(c.user.id)).toHaveLength(1);
  });

  test("無効化されたメンバーにも作る", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    await insertEncounterRow(a.user.id, b.user.id);
    await run("UPDATE users SET disabled_at = ? WHERE id = ?", new Date().toISOString(), b.user.id);
    expect(await grant()).toBe(1);
    expect(await grantNotificationsOf(b.user.id)).toHaveLength(1);
  });

  test("表示名が空白だけならタイトルは GitHub のユーザー名。50 文字を超える名前は 49 文字と「…」に切り、付与は止まらない", async () => {
    const a = await login({ name: "   " });
    const long = "あ".repeat(60);
    const b = await login({ name: long });
    const fifty = await login({ name: "い".repeat(50) });
    await insertEncounterRow(a.user.id, b.user.id);
    await insertEncounterRow(a.user.id, fifty.user.id);
    expect(await grant()).toBe(2);
    expect((await grantNotificationsOf(b.user.id))[0]?.title).toBe(a.user.githubUsername);
    expect((await grantNotificationsOf(a.user.id)).map((n) => n.title).sort()).toEqual(
      [`${"あ".repeat(49)}…`, "い".repeat(50)].sort(),
    );
  });

  test("取り消しでは通知を作らず、出した付与の通知は残る", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await grant();
    const before = await all(
      "SELECT * FROM notifications WHERE recipient_id IN (?, ?) ORDER BY seq",
      a.user.id,
      b.user.id,
    );
    expect(before).toHaveLength(2);
    expect((await cancel(id)).status).toBe(200);
    expect(
      await all(
        "SELECT * FROM notifications WHERE recipient_id IN (?, ?) ORDER BY seq",
        a.user.id,
        b.user.id,
      ),
    ).toEqual(before);
  });

  test("取り消してから付与しても、通知は作らない", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await cancel(id);
    expect(await grant()).toBe(0);
    expect(await grantNotificationsOf(a.user.id)).toEqual([]);
  });

  test("付与が 500 で失敗したら、通知も作らない（同じ batch）", async () => {
    const a = await loginAsMember();
    const b = await loginAsMember();
    const id = await insertEncounterRow(a.user.id, b.user.id);
    await run(
      `INSERT INTO point_entries (id, user_id, points, reason, encounter_id, task_title, dedupe_key, created_at)
       VALUES (?, ?, 10, 'encounter', ?, 'x', ?, ?)`,
      crypto.randomUUID(),
      a.user.id,
      id,
      `encounter:${id}:${a.user.id}`,
      new Date().toISOString(),
    );
    const res = await post("/api/admin/encounters/grant", admin.cookie);
    expect(res.status).toBe(500);
    expect(await grantNotificationsOf(a.user.id)).toEqual([]);
    expect(await grantNotificationsOf(b.user.id)).toEqual([]);
    await run("DELETE FROM point_entries WHERE encounter_id = ?", id);
    await cancel(id);
  });
});

describe("部分索引 encounters_pending_idx", () => {
  /** EXPLAIN QUERY PLAN の detail を 1 つの文字列にする */
  const plan = async (sql: string, ...params: unknown[]) =>
    (
      await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>()
    ).results
      .map((r) => r.detail)
      .join(" / ");

  test("未付与の件数・付与の 2 つの INSERT・通知の INSERT・付与の印の UPDATE が使う", async () => {
    const now = new Date().toISOString();
    expect(await plan(PENDING_COUNT_SQL)).toContain("encounters_pending_idx");
    expect(await plan(insertGrantSql("low"), 10, admin.user.id, now)).toContain(
      "encounters_pending_idx",
    );
    expect(await plan(insertGrantSql("high"), 10, admin.user.id, now)).toContain(
      "encounters_pending_idx",
    );
    expect(await plan(MARK_GRANTED_SQL, now, admin.user.id)).toContain("encounters_pending_idx");
    expect(await plan(INSERT_GRANT_NOTIFICATIONS_SQL, admin.user.id, now)).toContain(
      "encounters_pending_idx",
    );
  });
});
