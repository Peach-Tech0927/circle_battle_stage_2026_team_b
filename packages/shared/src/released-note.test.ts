import { describe, expect, test } from "vitest";
import {
  ADMIN_RELEASED_TASKS_LIMIT,
  RELEASED_NOTE_MAX,
  adminRejectBodySchema,
  adminReturnBodySchema,
  memberTaskDetailSchema,
  memberTaskSchema,
  mySummaryResponseSchema,
  taskTextLength,
} from "./index";

// 非承認・参加から外すときに、メンバーに伝える理由（#65）。
// 整え方は 改行をそろえる → 前後の空白を取る → NFC → 空なら null（理由なし）で、空でなければタスクの説明と同じ決まりで確かめる

/** 本文を検証し、成功したら整えたあとの reason を返す（省いたときは undefined） */
function reasonOf(body: unknown) {
  const result = adminRejectBodySchema.safeParse(body);
  if (!result.success) throw new Error(`失敗しました: ${result.error.issues[0]?.message}`);
  return result.data.reason;
}

/** 失敗したときのエラーの文の一覧（成功したら undefined） */
function errorsOf(body: unknown) {
  const result = adminRejectBodySchema.safeParse(body);
  return result.success ? undefined : result.error.issues.map((issue) => issue.message);
}

/** 家族の絵文字（男性 ZWJ 女性 ZWJ 女の子）。5 コードポイントで、見た目は 1 文字 */
const FAMILY = "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}";

describe("adminRejectBodySchema", () => {
  test("上限は 200 文字", () => {
    expect(RELEASED_NOTE_MAX).toBe(200);
  });

  test("{} は理由なし（reason を省いたまま）", () => {
    expect(reasonOf({})).toBeUndefined();
  });

  test("reason が空文字・null・空白だけなら理由なし（null）", () => {
    expect(reasonOf({ reason: "" })).toBeNull();
    expect(reasonOf({ reason: null })).toBeNull();
    expect(reasonOf({ reason: " \n\t　 " })).toBeNull();
    expect(reasonOf({ reason: "\r\n" })).toBeNull();
  });

  test("前後の空白を取り、改行は \\n にそろえて残す", () => {
    expect(reasonOf({ reason: "  1 行目\r\n2 行目\r3 行目\t  " })).toBe("1 行目\n2 行目\n3 行目");
  });

  test("NFC に整える（e + 結合アクセントは 1 文字になる）", () => {
    expect(reasonOf({ reason: "cafe\u0301" })).toBe("caf\u00e9");
  });

  test("200 文字ちょうどは通り、201 文字は断る", () => {
    expect(reasonOf({ reason: "あ".repeat(200) })).toBe("あ".repeat(200));
    expect(errorsOf({ reason: "あ".repeat(201) })).toEqual(["理由は200文字以内にしてください"]);
  });

  test("前後の空白は数えない（200 文字 + 前後の空白は通る）", () => {
    expect(reasonOf({ reason: `  ${"あ".repeat(200)}\n` })).toBe("あ".repeat(200));
  });

  test("長さはコードポイントで数える（絵文字 40 個 = 200 は通り、それに 1 文字足すと断る）", () => {
    expect(reasonOf({ reason: FAMILY.repeat(40) })).toBe(FAMILY.repeat(40));
    expect(errorsOf({ reason: `${FAMILY.repeat(40)}あ` })).toEqual([
      "理由は200文字以内にしてください",
    ]);
  });

  test("結合文字は NFC のあとで数える（200 個の e + U+0301 は 200 文字として通る）", () => {
    expect(reasonOf({ reason: "e\u0301".repeat(200) })).toBe("\u00e9".repeat(200));
  });

  test("改行・タブ以外の制御文字、NUL、双方向制御文字、行区切りは断る", () => {
    for (const ch of ["\u0000", "\u0007", "\u007f", "\u0085", "\u202e", "\u2066", "\u2028"]) {
      expect(errorsOf({ reason: `理由${ch}です` })).toEqual(["理由に使えない文字が含まれています"]);
    }
  });

  test("単独サロゲートは断る", () => {
    expect(errorsOf({ reason: "理由\ud800" })).toEqual(["理由に使えない文字が含まれています"]);
  });

  test("見えない文字だけの値は、理由なしにせず断る", () => {
    expect(errorsOf({ reason: "\u200b" })).toEqual(["理由が見えない文字だけになっています"]);
    expect(errorsOf({ reason: " \u200d\ufe0f " })).toEqual([
      "理由が見えない文字だけになっています",
    ]);
  });

  test("エラーは 1 件だけ（使えない文字と長すぎるが重なっても、先に見つかった方）", () => {
    expect(errorsOf({ reason: `${"あ".repeat(201)}\u0000` })).toEqual([
      "理由に使えない文字が含まれています",
    ]);
  });

  test("reason が文字列でも null でもなければ断る（数値・配列・オブジェクト・真偽値）", () => {
    for (const reason of [1, ["a"], { text: "a" }, true]) {
      expect(errorsOf({ reason })).toEqual(["理由は文字列で指定してください"]);
    }
  });

  test("オブジェクトでない本文（配列・数値・文字列・null）は断る", () => {
    for (const body of [[], ["理由"], 1, "理由", null]) {
      expect(errorsOf(body)).toEqual(["本文は { reason } の形で指定してください"]);
    }
  });

  test("知らない項目は断る", () => {
    expect(adminRejectBodySchema.safeParse({ reason: "a", note: "b" }).success).toBe(false);
  });

  test("画面の残り文字数（taskTextLength）は、スキーマと同じ数え方になる", () => {
    const value = `  ${"e\u0301".repeat(199)}\r\n${FAMILY}`;
    // 199 + 改行 1 + 絵文字 5 = 205
    expect(taskTextLength(value)).toBe(205);
    expect(errorsOf({ reason: value })).toEqual(["理由は200文字以内にしてください"]);
  });
});

describe("adminReturnBodySchema（差し戻しの本文。#78）", () => {
  const messages = (body: unknown) => {
    const result = adminReturnBodySchema.safeParse(body);
    return result.success ? undefined : result.error.issues.map((issue) => issue.message);
  };

  test("理由は必須。空・空白だけは「入力してください」、null と省略も断る", () => {
    for (const reason of ["", " \n\t　 "]) {
      expect(messages({ reason })).toEqual(["直してほしい点を入力してください"]);
    }
    expect(messages({ reason: null })).toEqual(["理由は文字列で指定してください"]);
    expect(adminReturnBodySchema.safeParse({}).success).toBe(false);
  });

  test("整え方と上限は、非承認の理由と同じ", () => {
    expect(adminReturnBodySchema.parse({ reason: "  日時を\r\n大きく " }).reason).toBe(
      "日時を\n大きく",
    );
    expect(messages({ reason: "あ".repeat(200) })).toBeUndefined();
    expect(messages({ reason: "あ".repeat(201) })).toEqual(["理由は200文字以内にしてください"]);
  });
});

describe("memberTaskDetailSchema", () => {
  const task = {
    id: "t1",
    title: "部室の掃除",
    description: "机と床",
    rewardPoints: 10,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    status: "open",
    capacity: null,
    closesAt: null,
    type: "contribution",
    submissionMethod: "discord",
    participantCount: 0,
    recruitmentStatus: "open",
    closedReasons: [],
    myProgress: null,
  } as const;

  test("adminRelease は必須で、null か { releasedAt, note } を受け取る", () => {
    const base = {
      ...task,
      adminReturn: null,
      approvalReversedAt: null,
      submission: null,
      quiz: null,
      ownQuiz: false,
    };
    expect(memberTaskDetailSchema.safeParse(base).success).toBe(false);
    expect(memberTaskDetailSchema.parse({ ...base, adminRelease: null }).adminRelease).toBeNull();
    const release = { releasedAt: "2026-12-19T00:00:00.000Z", note: "理由" };
    expect(memberTaskDetailSchema.parse({ ...base, adminRelease: release }).adminRelease).toEqual(
      release,
    );
  });

  test("adminReturn は必須で、null か { returnedAt, note } を受け取る。理由のない差し戻しは断る", () => {
    const base = {
      ...task,
      adminRelease: null,
      approvalReversedAt: null,
      submission: null,
      quiz: null,
      ownQuiz: false,
    };
    expect(memberTaskDetailSchema.safeParse(base).success).toBe(false);
    expect(memberTaskDetailSchema.parse({ ...base, adminReturn: null }).adminReturn).toBeNull();
    const returned = { returnedAt: "2026-12-19T00:00:00.000Z", note: "日時を大きく" };
    expect(memberTaskDetailSchema.parse({ ...base, adminReturn: returned }).adminReturn).toEqual(
      returned,
    );
    expect(
      memberTaskDetailSchema.safeParse({ ...base, adminReturn: { ...returned, note: null } })
        .success,
    ).toBe(false);
  });

  test("approvalReversedAt は必須で、null か日時を受け取る", () => {
    const base = {
      ...task,
      adminRelease: null,
      adminReturn: null,
      submission: null,
      quiz: null,
      ownQuiz: false,
    };
    expect(memberTaskDetailSchema.safeParse(base).success).toBe(false);
    for (const approvalReversedAt of [null, "2026-12-19T00:00:00.000Z"]) {
      expect(memberTaskDetailSchema.safeParse({ ...base, approvalReversedAt }).success).toBe(true);
    }
  });

  test("一覧と共通の memberTaskSchema には adminRelease がない（parse すると落ちる）", () => {
    const parsed = memberTaskSchema.parse({
      ...task,
      adminRelease: { releasedAt: "2026-12-19T00:00:00.000Z", note: "理由" },
    });
    expect(parsed).not.toHaveProperty("adminRelease");
  });
});

describe("mySummaryResponseSchema の adminReleasedTasks", () => {
  test("上限は 20 件", () => {
    expect(ADMIN_RELEASED_TASKS_LIMIT).toBe(20);
  });

  test("理由（note）は返さない（送られても落ちる）", () => {
    const parsed = mySummaryResponseSchema.parse({
      totalPoints: 0,
      weekPoints: 0,
      totalRank: null,
      weekRank: null,
      user: { id: "u1", githubUsername: "a", name: null, avatarUrl: null, isAdmin: false },
      activeTasks: [],
      adminReleasedTasks: [
        {
          progressId: "p1",
          task: { id: "t1", title: "部室の掃除" },
          releasedAt: "2026-12-19T00:00:00.000Z",
          note: "理由",
        },
      ],
      history: { items: [], nextCursor: null },
    });
    expect(parsed.adminReleasedTasks[0]).not.toHaveProperty("note");
  });
});
