import { describe, expect, test } from "vitest";
import {
  NOTIFICATION_KINDS,
  announcementInputSchema,
  notificationCursorSchema,
  notificationItemSchema,
  notificationPageQuerySchema,
  unreadCountResponseSchema,
} from "./index";

// お知らせ（#61）の入力とカーソルの決まり。文字の細かい決まりはタスクと同じ taskText なので、
// ここでは上限・下限と、改行の扱い（タイトルは断る、本文は許す）、知らない項目を代表で確かめる

const valid = { title: "部会のお知らせ", body: "来週の部会は休みです。\nよろしくお願いします。" };

const parse = (override: Record<string, unknown>) =>
  announcementInputSchema.safeParse({ ...valid, ...override });

/** 失敗したときに、どの項目のエラーかを返す（成功したら undefined） */
function errorPaths(override: Record<string, unknown>) {
  const result = parse(override);
  return result.success ? undefined : result.error.issues.map((issue) => issue.path[0]);
}

describe("announcementInputSchema", () => {
  test("正しい入力は通り、前後の空白を取って保存する", () => {
    expect(parse({ title: "  お知らせ  " }).data).toEqual({ ...valid, title: "お知らせ" });
  });

  test("タイトルは 50 文字まで通り、51 文字は断る", () => {
    expect(parse({ title: "あ".repeat(50) }).success).toBe(true);
    expect(errorPaths({ title: "あ".repeat(51) })).toEqual(["title"]);
  });

  test("本文は 3000 文字まで通り、3001 文字は断る", () => {
    expect(parse({ body: "あ".repeat(3000) }).success).toBe(true);
    expect(errorPaths({ body: "あ".repeat(3001) })).toEqual(["body"]);
  });

  test.each([
    ["空", ""],
    ["空白だけ", "   "],
    ["ゼロ幅スペースだけ", "\u200b"],
  ])("タイトルと本文が %s なら断る", (_, value) => {
    expect(errorPaths({ title: value })).toEqual(["title"]);
    expect(errorPaths({ body: value })).toEqual(["body"]);
  });

  test("タイトルの改行は断り、本文の改行は \\n にそろえて通す", () => {
    expect(errorPaths({ title: "a\nb" })).toEqual(["title"]);
    expect(parse({ body: "a\r\nb\rc" }).data?.body).toBe("a\nb\nc");
  });

  test.each([
    ["単独サロゲート", "a\ud800"],
    ["NUL", "a\u0000b"],
    ["双方向制御文字（RLO）", "a\u202eb"],
  ])("%s を含むと断る", (_, value) => {
    expect(errorPaths({ title: value })).toEqual(["title"]);
    expect(errorPaths({ body: value })).toEqual(["body"]);
  });

  test("ないとき・文字列でないときは断る", () => {
    expect(announcementInputSchema.safeParse({ title: "t" }).success).toBe(false);
    expect(errorPaths({ title: 1 })).toEqual(["title"]);
  });

  test.each(["id", "kind", "createdBy", "createdAt", "recipientId"])("%s を送ると断る", (key) => {
    expect(parse({ [key]: "x" }).success).toBe(false);
  });
});

describe("notificationCursorSchema", () => {
  test.each(["1", "20", "9007199254740991"])("%s は通る", (value) => {
    expect(notificationCursorSchema.safeParse(value).success).toBe(true);
  });

  test.each([
    ["0", "0"],
    ["先頭の 0", "01"],
    ["マイナス", "-1"],
    ["小数", "1.5"],
    ["指数", "1e3"],
    ["空白", " 1"],
    ["空", ""],
    ["安全な整数を超える", "9007199254740993"],
    ["17 桁", "12345678901234567"],
  ])("%s は断る", (_, value) => {
    expect(notificationCursorSchema.safeParse(value).success).toBe(false);
  });
});

describe("応答のスキーマ", () => {
  test("一覧の 1 件は、書いた運営・宛先・通し番号・本文を落とす", () => {
    const parsed = notificationItemSchema.parse({
      id: "n1",
      kind: "approved",
      title: "掃除",
      points: 10,
      taskId: "t1",
      createdAt: "2026-12-19T00:00:00.000Z",
      read: false,
      createdBy: "admin",
      recipientId: "u1",
      seq: 3,
      body: "本文",
    });
    expect(Object.keys(parsed).sort()).toEqual(
      ["createdAt", "id", "kind", "points", "read", "taskId", "title"].sort(),
    );
  });

  test("出会いの付与（encounter_granted）は、タスクに結び付かない（taskId が null）1 件として通り、知らない種類は断る", () => {
    expect(NOTIFICATION_KINDS).toContain("encounter_granted");
    const item = {
      id: "n2",
      kind: "encounter_granted",
      title: "もも",
      points: 10,
      taskId: null,
      createdAt: "2026-12-19T00:00:00.000Z",
      read: false,
    };
    expect(notificationItemSchema.parse(item)).toEqual(item);
    expect(notificationItemSchema.safeParse({ ...item, kind: "encounter" }).success).toBe(false);
  });

  test("運営になった（admin_granted）は、タスクにも点数にも結び付かない 1 件として通る", () => {
    expect(NOTIFICATION_KINDS).toContain("admin_granted");
    const item = {
      id: "n3",
      kind: "admin_granted",
      title: "運営になりました",
      points: null,
      taskId: null,
      createdAt: "2026-12-19T00:00:00.000Z",
      read: false,
    };
    expect(notificationItemSchema.parse(item)).toEqual(item);
  });

  test("未読の件数は 0〜100", () => {
    expect(unreadCountResponseSchema.safeParse({ count: 100 }).success).toBe(true);
    expect(unreadCountResponseSchema.safeParse({ count: 101 }).success).toBe(false);
    expect(unreadCountResponseSchema.safeParse({ count: -1 }).success).toBe(false);
  });
});

describe("notificationPageQuerySchema", () => {
  test("cursor だけ・空は通り、知らないキーは断る", () => {
    expect(notificationPageQuerySchema.safeParse({}).success).toBe(true);
    expect(notificationPageQuerySchema.safeParse({ cursor: "12" }).success).toBe(true);
    expect(notificationPageQuerySchema.safeParse({ cursro: "12" }).success).toBe(false);
  });
});
