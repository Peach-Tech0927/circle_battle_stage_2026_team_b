import { describe, expect, test } from "vitest";
import { weekRange } from "../src/points/week";

// 週の境界（日本時間の月曜 0:00 始まり）。2026-12-14 は月曜日

describe("weekRange", () => {
  test("日本時間の月曜 0:00 ちょうどは、その週の始まり", () => {
    // 2026-12-14 00:00 JST
    expect(weekRange(new Date("2026-12-13T15:00:00.000Z"))).toEqual({
      lastWeekStart: "2026-12-06T15:00:00.000Z",
      weekStart: "2026-12-13T15:00:00.000Z",
      nextWeekStart: "2026-12-20T15:00:00.000Z",
    });
  });

  test("その 1 ミリ秒前（日曜 23:59:59.999 JST）は前の週", () => {
    expect(weekRange(new Date("2026-12-13T14:59:59.999Z"))).toEqual({
      lastWeekStart: "2026-11-29T15:00:00.000Z",
      weekStart: "2026-12-06T15:00:00.000Z",
      nextWeekStart: "2026-12-13T15:00:00.000Z",
    });
  });

  test("日曜 23:59 JST は、その週の終わり", () => {
    // 2026-12-20（日）23:59 JST
    expect(weekRange(new Date("2026-12-20T14:59:00.000Z")).weekStart).toBe(
      "2026-12-13T15:00:00.000Z",
    );
  });

  test("UTC ではまだ日曜でも、日本時間で月曜なら新しい週", () => {
    // UTC では 2026-12-13（日）23:59、日本時間では 2026-12-14（月）8:59
    expect(weekRange(new Date("2026-12-13T23:59:00.000Z")).weekStart).toBe(
      "2026-12-13T15:00:00.000Z",
    );
  });

  test("UTC の月曜 0:00（日本時間の月曜 9:00）を週の始まりと取り違えない", () => {
    expect(weekRange(new Date("2026-12-14T00:00:00.000Z")).weekStart).toBe(
      "2026-12-13T15:00:00.000Z",
    );
  });

  test("月と年をまたぐ週", () => {
    // 2027-01-01（金）0:00 JST。週は 2026-12-28（月）0:00 JST から
    expect(weekRange(new Date("2026-12-31T15:00:00.000Z"))).toEqual({
      lastWeekStart: "2026-12-20T15:00:00.000Z",
      weekStart: "2026-12-27T15:00:00.000Z",
      nextWeekStart: "2027-01-03T15:00:00.000Z",
    });
  });

  test("どの時刻でも、開始 ≦ いま < 次の週の開始 が文字列の比較で成り立つ", () => {
    // 1 週間を 7 時間ずつずらして確かめる
    const base = Date.parse("2026-12-10T00:00:00.000Z");
    for (let hours = 0; hours < 24 * 14; hours += 7) {
      const now = new Date(base + hours * 60 * 60 * 1000);
      const { lastWeekStart, weekStart, nextWeekStart } = weekRange(now);
      const iso = now.toISOString();
      expect(weekStart <= iso && iso < nextWeekStart).toBe(true);
      expect(Date.parse(nextWeekStart) - Date.parse(weekStart)).toBe(7 * 24 * 60 * 60 * 1000);
      expect(Date.parse(weekStart) - Date.parse(lastWeekStart)).toBe(7 * 24 * 60 * 60 * 1000);
    }
  });
});
