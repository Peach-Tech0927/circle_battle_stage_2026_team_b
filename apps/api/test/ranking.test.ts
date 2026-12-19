import type { RankingResponse, RisingResponse } from "@app/shared";
import { afterEach, describe, expect, test, vi } from "vitest";
import { insertReversal, loginAsAdmin, loginAsMember, send } from "./helpers";
import { freezeTime, grantTo } from "./points-helpers";

// 今週のランキングと急上昇（/api/ranking、/api/ranking/rising）。
// 同じファイルのテストは D1 を共有するので、テストごとに 3 週ずつ離れた別の週を使い、
// 今週・先週の集計にほかのテストの行が混ざらないようにする。累計のランキングは ranking-total.test.ts

const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
/** 2026-01-05（月）0:00 JST */
const BASE_WEEK = Date.parse("2026-01-04T15:00:00.000Z");

/** k 番目のテスト用の週の開始（日本時間の月曜 0:00） */
const weekStartOf = (k: number) => BASE_WEEK + k * 21 * DAY;
/** 週の開始からずらした時刻の ISO 文字列 */
const iso = (ms: number) => new Date(ms).toISOString();

afterEach(() => {
  // 次のテストや login() が本物の時刻を使えるよう戻す
  vi.useRealTimers();
});

async function getRanking(period: string, cookie?: string) {
  return send("GET", `/api/ranking?period=${period}`, cookie);
}

async function rankingOf(period: "week" | "total", cookie: string) {
  const res = await getRanking(period, cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as RankingResponse;
}

describe("GET /api/ranking", () => {
  test("未ログインは 401", async () => {
    expect((await getRanking("week")).status).toBe(401);
  });

  test("period がない・不正なら 400", async () => {
    const { cookie } = await loginAsMember();
    for (const query of ["", "?period=month", "?period=WEEK"]) {
      const res = await send("GET", `/api/ranking${query}`, cookie);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ ok: false, error: "invalid_period" });
    }
  });

  test("今週: 同点は同じ順位で次を飛ばし、合計 0 以下の人と週の外の行は数えない", async () => {
    const start = weekStartOf(0);
    freezeTime(iso(start + 3 * DAY));
    const viewer = await loginAsMember();
    const a = await loginAsMember();
    const b = await loginAsMember();
    const c = await loginAsMember();
    const zero = await loginAsMember();
    const outside = await loginAsMember();

    // 週の始まりちょうどの行は今週に入る
    await grantTo(a.user.id, 30, iso(start));
    await grantTo(b.user.id, 30, iso(start + DAY));
    await grantTo(c.user.id, 5, iso(start + DAY));
    await grantTo(c.user.id, 5, iso(start + 2 * DAY));
    // 付与して同じ週に取り消すと 0 点。載らない
    const grant = await grantTo(zero.user.id, 10, iso(start + HOUR));
    await insertReversal(grant, { createdAt: iso(start + 2 * HOUR) });
    // 週の始まりの 1 ミリ秒前と、次の週の始まりちょうどの行は今週ではない
    await grantTo(outside.user.id, 100, iso(start - 1));
    await grantTo(outside.user.id, 100, iso(start + 7 * DAY));

    const ranking = await rankingOf("week", viewer.cookie);
    expect(ranking.period).toBe("week");
    expect(ranking.weekStart).toBe(iso(start));
    expect(ranking.nextWeekStart).toBe(iso(start + 7 * DAY));
    // 同点の 2 人は ID 順に並べる
    const [first, second] = [a.user, b.user].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(ranking.entries.map((e) => [e.rank, e.user.id, e.points])).toEqual([
      [1, first?.id, 30],
      [1, second?.id, 30],
      [3, c.user.id, 10],
    ]);
    // 台帳に行がない本人は、0 点で順位なし
    expect(ranking.me).toEqual({ rank: null, points: 0 });
  });

  test("ほかの人に見せる項目だけを返す（運営かどうかやメールは返さない）", async () => {
    const start = weekStartOf(7);
    freezeTime(iso(start + 3 * DAY));
    const { cookie } = await loginAsMember();
    const admin = await loginAsAdmin();
    await grantTo(admin.user.id, 10, iso(start + DAY));
    const ranking = await rankingOf("week", cookie);
    expect(Object.keys(ranking).sort()).toEqual(
      ["entries", "me", "nextWeekStart", "period", "truncated", "weekStart"].sort(),
    );
    expect(ranking.entries.length).toBeGreaterThan(0);
    for (const entry of ranking.entries) {
      expect(Object.keys(entry).sort()).toEqual(["points", "rank", "user"]);
      expect(Object.keys(entry.user).sort()).toEqual(
        ["avatarUrl", "githubUsername", "id", "name"].sort(),
      );
    }
  });

  test("先週の付与を今週取り消すと、今週はマイナス・累計は 0 で、どちらにも載らない。先週の順位は変わらない", async () => {
    const start = weekStartOf(1);
    freezeTime(iso(start + 3 * DAY));
    const member = await loginAsMember();
    const grant = await grantTo(member.user.id, 10, iso(start - 3 * DAY));
    await insertReversal(grant, { createdAt: iso(start + DAY) });

    const week = await rankingOf("week", member.cookie);
    expect(week.me).toEqual({ rank: null, points: -10 });
    expect(week.entries.map((e) => e.user.id)).not.toContain(member.user.id);

    const total = await rankingOf("total", member.cookie);
    expect(total.me).toEqual({ rank: null, points: 0 });
    expect(total.entries.map((e) => e.user.id)).not.toContain(member.user.id);

    // 先週の時点に戻して見ると、先週のランキングには 10 点で 1 位のまま残っている
    freezeTime(iso(start - DAY));
    const lastWeek = await rankingOf("week", member.cookie);
    expect(lastWeek.me).toEqual({ rank: 1, points: 10 });
    expect(lastWeek.entries).toEqual([
      { rank: 1, user: expect.objectContaining({ id: member.user.id }), points: 10 },
    ]);
  });

  test("自分の順位と合計を返す（同点なら同じ順位）", async () => {
    const start = weekStartOf(2);
    freezeTime(iso(start + 3 * DAY));
    const viewer = await loginAsMember();
    const top = await loginAsMember();
    const tie = await loginAsMember();
    await grantTo(top.user.id, 50, iso(start + DAY));
    await grantTo(tie.user.id, 20, iso(start + DAY));
    await grantTo(viewer.user.id, 20, iso(start + 2 * DAY));

    const ranking = await rankingOf("week", viewer.cookie);
    expect(ranking.me).toEqual({ rank: 2, points: 20 });
    expect(ranking.entries.map((e) => e.rank)).toEqual([1, 2, 2]);
  });

  test("今週と累計の違い: 先週だけ獲得した人は、累計には載り今週には載らない", async () => {
    const start = weekStartOf(3);
    freezeTime(iso(start + 3 * DAY));
    const viewer = await loginAsMember();
    const past = await loginAsMember();
    const current = await loginAsMember();
    await grantTo(past.user.id, 100, iso(start - 2 * DAY));
    await grantTo(current.user.id, 5, iso(start + DAY));
    await grantTo(current.user.id, 7, iso(start - 2 * DAY));

    const week = await rankingOf("week", viewer.cookie);
    expect(week.entries.map((e) => [e.user.id, e.points])).toEqual([[current.user.id, 5]]);

    // 累計にはほかのテストの人も載るので、この 2 人の点数だけを確かめる
    const total = await rankingOf("total", viewer.cookie);
    const pointsOf = (id: string) => total.entries.find((e) => e.user.id === id)?.points;
    expect(pointsOf(past.user.id)).toBe(100);
    expect(pointsOf(current.user.id)).toBe(12);
    expect(pointsOf(viewer.user.id)).toBeUndefined();
  });
});

async function risingOf(cookie: string) {
  const res = await send("GET", "/api/ranking/rising", cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as RisingResponse;
}

describe("GET /api/ranking/rising", () => {
  test("未ログインは 401", async () => {
    expect((await send("GET", "/api/ranking/rising")).status).toBe(401);
  });

  test("伸びが大きい順に 3 人まで。同じ伸びなら今週の合計が多い順。先週のほうが多い人や今週 0 の人は出ない", async () => {
    const start = weekStartOf(4);
    freezeTime(iso(start + 3 * DAY));
    const viewer = await loginAsMember();
    const [a, b, c, d, down, cancelled, reversedLast] = await Promise.all(
      Array.from({ length: 7 }, () => loginAsMember()),
    ).then((list) => list.map((l) => l.user.id));
    if (!a || !b || !c || !d || !down || !cancelled || !reversedLast)
      throw new Error("unreachable");
    const lastWeek = iso(start - 2 * DAY);
    const thisWeek = iso(start + DAY);

    await grantTo(a, 50, thisWeek); // 伸び 50
    await grantTo(b, 10, lastWeek);
    await grantTo(b, 40, thisWeek); // 伸び 30、今週 40
    await grantTo(c, 30, thisWeek); // 伸び 30、今週 30
    await grantTo(d, 20, lastWeek);
    await grantTo(d, 25, thisWeek); // 伸び 5。4 番目なので出ない
    await grantTo(down, 30, lastWeek);
    await grantTo(down, 10, thisWeek); // 伸び -20
    // 今週付与して今週取り消した人は、今週 0 点
    const g1 = await grantTo(cancelled, 10, thisWeek);
    await insertReversal(g1, { createdAt: iso(start + 2 * DAY) });
    // 先週の付与を今週取り消した人は、今週 -10・先週 10
    const g2 = await grantTo(reversedLast, 10, lastWeek);
    await insertReversal(g2, { createdAt: thisWeek });

    const rising = await risingOf(viewer.cookie);
    expect(rising.weekStart).toBe(iso(start));
    expect(rising.entries.map((e) => [e.user.id, e.gain, e.weekPoints, e.lastWeekPoints])).toEqual([
      [a, 50, 50, 0],
      [b, 30, 40, 10],
      [c, 30, 30, 0],
    ]);
    for (const entry of rising.entries) {
      expect(Object.keys(entry).sort()).toEqual(["gain", "lastWeekPoints", "user", "weekPoints"]);
      expect(Object.keys(entry.user).sort()).toEqual(
        ["avatarUrl", "githubUsername", "id", "name"].sort(),
      );
    }
  });

  test("伸びも今週の合計も同じなら ID 順。先週がマイナスでも、今週が 0 なら出ない", async () => {
    const start = weekStartOf(5);
    freezeTime(iso(start + 3 * DAY));
    const viewer = await loginAsMember();
    const [x, y, minusOnly, minusThenOne] = await Promise.all(
      Array.from({ length: 4 }, () => loginAsMember()),
    ).then((list) => list.map((l) => l.user.id));
    if (!x || !y || !minusOnly || !minusThenOne) throw new Error("unreachable");
    const thisWeek = iso(start + DAY);

    await grantTo(x, 10, thisWeek);
    await grantTo(y, 10, thisWeek);
    // 先々週の付与を先週取り消すと、先週は -10
    for (const id of [minusOnly, minusThenOne]) {
      const grant = await grantTo(id, 10, iso(start - 10 * DAY));
      await insertReversal(grant, { createdAt: iso(start - 2 * DAY) });
    }
    // 今週 1 点なら伸びは 11 で、いちばん上に出る
    await grantTo(minusThenOne, 1, thisWeek);

    const rising = await risingOf(viewer.cookie);
    const [first, second] = [x, y].sort();
    expect(rising.entries.map((e) => [e.user.id, e.gain])).toEqual([
      [minusThenOne, 11],
      [first, 10],
      [second, 10],
    ]);
  });

  test("伸びが 1 未満の人と、今週の合計が 1 未満の人は出ない（3 人に満たなくても）", async () => {
    const start = weekStartOf(6);
    freezeTime(iso(start + 3 * DAY));
    const viewer = await loginAsMember();
    const [onlyLast, flat, minusLast, cancelled] = await Promise.all(
      Array.from({ length: 4 }, () => loginAsMember()),
    ).then((list) => list.map((l) => l.user.id));
    if (!onlyLast || !flat || !minusLast || !cancelled) throw new Error("unreachable");
    const lastWeek = iso(start - 2 * DAY);
    const thisWeek = iso(start + DAY);

    // 先週だけ獲得（伸び -10）
    await grantTo(onlyLast, 10, lastWeek);
    // 先週も今週も 10 点（伸び 0）
    await grantTo(flat, 10, lastWeek);
    await grantTo(flat, 10, thisWeek);
    // 先週 -10・今週 0（伸び 10 だが今週 0）
    const old = await grantTo(minusLast, 10, iso(start - 10 * DAY));
    await insertReversal(old, { createdAt: lastWeek });
    // 今週付与して今週取り消し（伸び 0・今週 0）
    const g = await grantTo(cancelled, 10, thisWeek);
    await insertReversal(g, { createdAt: iso(start + 2 * DAY) });

    const rising = await risingOf(viewer.cookie);
    expect(rising.entries).toEqual([]);
  });
});
