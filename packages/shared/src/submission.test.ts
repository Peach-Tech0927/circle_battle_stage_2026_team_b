import { describe, expect, test } from "vitest";
import {
  ADMIN_ACTION_ERRORS,
  SUBMISSION_BODY_MAX,
  adminApproveBodySchema,
  adminSubmissionDetailSchema,
  createTaskSchema,
  editSubmissionBodySchema,
  submissionBodySchema,
  submitBodySchema,
  updateTaskSchema,
} from "./index";

// 成長タスクの提出のしかた（#75 の PR 1）の共有スキーマ。
// 方式と種類の組み合わせ、提出する内容の境界、判定の依頼・修正・承認の本文、運営向けの提出物の詳細の応答を確かめる

const growth = {
  title: "自己紹介を書く",
  description: "自己紹介を書いて提出する",
  rewardPoints: 20,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "growth",
} as const;
const contribution = { ...growth, type: "contribution" } as const;

const pathsOf = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? undefined : result.error?.issues.map((issue) => issue.path[0]);

describe("createTaskSchema の submissionMethod", () => {
  test("省くと discord になる", () => {
    expect(createTaskSchema.parse(growth).submissionMethod).toBe("discord");
    expect(createTaskSchema.parse(contribution).submissionMethod).toBe("discord");
  });

  test.each(["discord", "site"] as const)("成長タスクは %s を選べる", (method) => {
    expect(createTaskSchema.parse({ ...growth, submissionMethod: method }).submissionMethod).toBe(
      method,
    );
  });

  test("貢献タスクは discord だけ。site は submissionMethod の項目のエラーで断る", () => {
    expect(
      createTaskSchema.safeParse({ ...contribution, submissionMethod: "discord" }).success,
    ).toBe(true);
    const result = createTaskSchema.safeParse({ ...contribution, submissionMethod: "site" });
    expect(pathsOf(result)).toEqual(["submissionMethod"]);
    expect(result.error?.issues[0]?.message).toBe("提出のしかたを選べるのは成長タスクだけです");
  });

  test.each([
    ["まだ作れない quiz", "quiz"],
    ["知らない値", "email"],
    ["null", null],
  ])("%s は断り、エラーは 1 件だけ", (_, method) => {
    for (const base of [growth, contribution]) {
      expect(pathsOf(createTaskSchema.safeParse({ ...base, submissionMethod: method }))).toEqual([
        "submissionMethod",
      ]);
    }
  });

  test("編集のスキーマには含めない（送ったら知らない項目として断る）", () => {
    expect(updateTaskSchema.safeParse({ submissionMethod: "site" }).success).toBe(false);
  });
});

describe("submissionBodySchema（提出する内容）", () => {
  test("上限は 3000 文字", () => {
    expect(SUBMISSION_BODY_MAX).toBe(3000);
  });

  test.each([
    ["1 文字", "あ"],
    ["3000 文字", "あ".repeat(3000)],
    ["改行とタブ", "# 見出し\n\n- 1\n\t- 2"],
  ])("%s は通る", (_, value) => {
    expect(submissionBodySchema.safeParse(value).success).toBe(true);
  });

  test.each([
    ["空", ""],
    ["空白だけ", " \n\t\u3000"],
    ["見えない文字だけ", "\u200b\u200b"],
    ["3001 文字", "あ".repeat(3001)],
    ["制御文字", "a\u0000b"],
    ["双方向制御文字", "a\u202eb"],
    ["単独サロゲート", "a\ud800b"],
    ["文字列でない", 1],
  ])("%s は断る", (_, value) => {
    expect(submissionBodySchema.safeParse(value).success).toBe(false);
  });

  test("空のときの文は「提出する内容を入力してください」", () => {
    expect(submissionBodySchema.safeParse("  ").error?.issues[0]?.message).toBe(
      "提出する内容を入力してください",
    );
  });

  test("前後の空白を取ってから数え、改行を \\n にそろえて NFC で保存する", () => {
    expect(submissionBodySchema.parse(`  ${"あ".repeat(3000)}  `)).toHaveLength(3000);
    expect(submissionBodySchema.parse("1\r\n2\r3か\u3099")).toBe("1\n2\n3が");
  });
});

describe("判定の依頼・修正・承認の本文", () => {
  test("判定の依頼は body が任意で、知らない項目は断る", () => {
    expect(submitBodySchema.parse({})).toEqual({});
    expect(submitBodySchema.parse({ body: " 内容 " })).toEqual({ body: "内容" });
    expect(submitBodySchema.safeParse({ body: "" }).success).toBe(false);
    expect(submitBodySchema.safeParse({ body: "内容", extra: 1 }).success).toBe(false);
  });

  test("修正は body が必須", () => {
    expect(editSubmissionBodySchema.safeParse({}).success).toBe(false);
    expect(editSubmissionBodySchema.parse({ body: "内容" })).toEqual({ body: "内容" });
  });

  test("承認は submissionRevision が任意で、1 以上の整数だけ", () => {
    expect(adminApproveBodySchema.parse({})).toEqual({});
    expect(adminApproveBodySchema.parse({ submissionRevision: 1 })).toEqual({
      submissionRevision: 1,
    });
    for (const value of [0, -1, 1.5, "1", null]) {
      expect(adminApproveBodySchema.safeParse({ submissionRevision: value }).success).toBe(false);
    }
    expect(adminApproveBodySchema.safeParse({ revision: 1 }).success).toBe(false);
  });

  test("承認の断りの理由に submission_changed がある", () => {
    expect(ADMIN_ACTION_ERRORS).toContain("submission_changed");
  });
});

describe("adminSubmissionDetailSchema", () => {
  const detail = {
    progressId: "p1",
    status: "submitted",
    joinedAt: "2026-12-18T00:00:00.000Z",
    submittedAt: "2026-12-19T00:00:00.000Z",
    user: { id: "u1", githubUsername: "momo", name: null, avatarUrl: null },
    task: {
      id: "t1",
      title: "自己紹介を書く",
      type: "growth",
      rewardPoints: 20,
      submissionMethod: "site",
    },
    submission: {
      body: "内容",
      images: [{ id: "img-1", contentType: "image/png", byteSize: 10 }],
      revision: 1,
      createdAt: "2026-12-19T00:00:00.000Z",
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
    grant: null,
  };

  test("提出物は null でもよく、外れた進捗（released）も受け取る", () => {
    expect(adminSubmissionDetailSchema.safeParse(detail).success).toBe(true);
    expect(
      adminSubmissionDetailSchema.safeParse({ ...detail, status: "released", submission: null })
        .success,
    ).toBe(true);
  });

  test("ユーザーに運営かどうかが混ざっていても、応答からは落とす", () => {
    const parsed = adminSubmissionDetailSchema.parse({
      ...detail,
      user: { ...detail.user, isAdmin: true },
    });
    expect(parsed.user).not.toHaveProperty("isAdmin");
  });
});
