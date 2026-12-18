import { describe, expect, test } from "vitest";
import { createTaskSchema, updateTaskSchema, memberTaskSchema } from "./index";

// 正しい入力。各テストでは 1 項目だけを変えて、その項目の決まりだけを確かめる
const valid = {
  title: "部室の掃除",
  description: "机と床をきれいにする",
  rewardPoints: 100,
  status: "open",
  capacity: 3,
  closesAt: "2026-12-31T09:00:00.000Z",
  type: "contribution",
} as const;

function parse(override: Record<string, unknown>) {
  return createTaskSchema.safeParse({ ...valid, ...override });
}

/** 失敗したときに、どの項目のエラーかを返す（成功したら undefined） */
function errorPaths(override: Record<string, unknown>) {
  const result = parse(override);
  return result.success ? undefined : result.error.issues.map((issue) => issue.path[0]);
}

describe("createTaskSchema", () => {
  test("正しい入力は通る", () => {
    expect(parse({}).success).toBe(true);
  });

  describe("タイトル", () => {
    test("50 文字は通る", () => {
      expect(parse({ title: "あ".repeat(50) }).success).toBe(true);
    });
    test("51 文字は断る", () => {
      expect(errorPaths({ title: "あ".repeat(51) })).toEqual(["title"]);
    });
    test("空白だけは断る（前後の空白を取ってから数える）", () => {
      expect(errorPaths({ title: "   " })).toEqual(["title"]);
    });
  });

  describe("説明", () => {
    test("3,000 文字は通る", () => {
      expect(parse({ description: "あ".repeat(3000) }).success).toBe(true);
    });
    test("3,001 文字は断る", () => {
      expect(errorPaths({ description: "あ".repeat(3001) })).toEqual(["description"]);
    });
  });

  describe("ポイント", () => {
    test.each([1, 10000])("%i は通る", (rewardPoints) => {
      expect(parse({ rewardPoints }).success).toBe(true);
    });
    test.each([0, 10001, 1.5])("%d は断る", (rewardPoints) => {
      expect(errorPaths({ rewardPoints })).toEqual(["rewardPoints"]);
    });
  });

  describe("定員", () => {
    test.each([1, 500, null])("%s は通る", (capacity) => {
      expect(parse({ capacity }).success).toBe(true);
    });
    test.each([0, 501])("%i は断る", (capacity) => {
      expect(errorPaths({ capacity })).toEqual(["capacity"]);
    });
  });

  describe("締め切り日時", () => {
    test("UTC のミリ秒付きは通る", () => {
      expect(parse({ closesAt: "2026-12-31T09:00:00.000Z" }).success).toBe(true);
    });
    test("null（無期限）は通る", () => {
      expect(parse({ closesAt: null }).success).toBe(true);
    });
    test.each([
      ["ミリ秒なし", "2026-12-31T09:00:00Z"],
      ["+09:00 付き", "2026-12-31T18:00:00.000+09:00"],
      ["実在しない日付", "2026-02-30T09:00:00.000Z"],
    ])("%s は断る", (_, closesAt) => {
      expect(errorPaths({ closesAt })).toEqual(["closesAt"]);
    });
  });

  describe("種類", () => {
    test.each(["growth", "contribution"])("%s は通る（成長は定員・締め切りなし）", (type) => {
      expect(parse({ type, capacity: null, closesAt: null }).success).toBe(true);
    });
    test.each([
      ["real（作成画面では選べない）", "real"],
      ["不正な値", "event"],
      ["未指定", undefined],
    ])("%s は断る", (_, type) => {
      expect(errorPaths({ type })).toEqual(["type"]);
    });
    test("成長で定員ありは、定員のエラーとして断る", () => {
      expect(errorPaths({ type: "growth", capacity: 3, closesAt: null })).toEqual(["capacity"]);
    });
    test("成長で締め切りありは、締め切りのエラーとして断る", () => {
      expect(errorPaths({ type: "growth", capacity: null })).toEqual(["closesAt"]);
    });
    test("成長で定員・締め切りの両方ありは、両方の項目のエラーになる", () => {
      expect(errorPaths({ type: "growth" })).toEqual(["capacity", "closesAt"]);
    });
    test("ほかの項目にエラーがあっても、成長の定員のエラーも出る", () => {
      expect(errorPaths({ type: "growth", title: "", closesAt: null })).toEqual([
        "title",
        "capacity",
      ]);
    });
  });

  // id や作成日時はサーバー側で決めるので、送られてきたら断る（strictObject）
  test.each(["id", "createdBy", "createdAt", "updatedAt"])("%s を送ると断る", (key) => {
    expect(parse({ [key]: "x" }).success).toBe(false);
  });
});

describe("updateTaskSchema", () => {
  const { type: _type, ...editable } = valid;

  test("type なしの入力は通る", () => {
    expect(updateTaskSchema.safeParse(editable).success).toBe(true);
  });

  // 種類は作成後に変えられないので、送られてきたら断る（strictObject）
  test("type を送ると断る", () => {
    const result = updateTaskSchema.safeParse({ ...editable, type: "contribution" });
    expect(result.success).toBe(false);
    expect(result.error?.issues).toContainEqual(
      expect.objectContaining({ code: "unrecognized_keys", keys: ["type"] }),
    );
  });

  // 成長タスクかどうかは DB に保存された種類で決まるので、ここでは定員・締め切りを断らない（API で確かめる）
  test("定員・締め切りありも通る", () => {
    expect(updateTaskSchema.safeParse(editable).data).toMatchObject({ capacity: 3 });
  });
});

describe("memberTaskSchema", () => {
  const progress = {
    id: "p1",
    taskId: "t1",
    status: "submitted",
    releasedReason: null,
    createdAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
  };
  const task = {
    id: "t1",
    title: "部室の掃除",
    description: "机と床をきれいにする",
    rewardPoints: 10,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    status: "open",
    capacity: 5,
    closesAt: null,
    type: "contribution",
    participantCount: 3,
    recruitmentStatus: "open",
    closedReasons: [],
    myProgress: progress,
  };

  test("追加の項目を含むタスクは通る", () => {
    expect(memberTaskSchema.safeParse(task).success).toBe(true);
  });

  test("myProgress は null でもよい", () => {
    expect(memberTaskSchema.safeParse({ ...task, myProgress: null }).success).toBe(true);
  });

  // 一覧・詳細では、外れた進捗は返さない（null にする）
  test("myProgress に released は入らない", () => {
    const released = { ...progress, status: "released", releasedReason: "member" };
    expect(memberTaskSchema.safeParse({ ...task, myProgress: released }).success).toBe(false);
  });

  test("知らない募集終了の理由は断る", () => {
    expect(memberTaskSchema.safeParse({ ...task, closedReasons: ["unknown"] }).success).toBe(false);
  });

  // 作成者が分かると誰が運営か分かるので、作成者の項目は返さない（#28 の 6 節）
  test("作成者（createdBy・creator）を渡されても、結果には含めない", () => {
    const parsed = memberTaskSchema.parse({
      ...task,
      createdBy: "u1",
      creator: { id: "u1", name: null, githubUsername: "admin", avatarUrl: null },
    });
    expect(parsed).not.toHaveProperty("createdBy");
    expect(parsed).not.toHaveProperty("creator");
  });
});
