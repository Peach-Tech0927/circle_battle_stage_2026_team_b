import { describe, expect, test } from "vitest";
import {
  adminApproveResponseSchema,
  adminParticipantsResponseSchema,
  adminRecentGrantsResponseSchema,
  adminRejectResponseSchema,
  adminReverseResponseSchema,
  adminSubmissionsResponseSchema,
} from "./index";

// 運営の承認まわりの応答の形

const user = { id: "u1", githubUsername: "momo", name: null, avatarUrl: null };
const task = {
  id: "t1",
  title: "部室の掃除",
  type: "growth",
  rewardPoints: 10,
  submissionMethod: "discord",
} as const;
const entry = {
  id: "e1",
  userId: "u1",
  points: 10,
  taskTitle: "部室の掃除",
  createdAt: "2026-12-19T00:00:00.000Z",
};

describe("adminSubmissionsResponseSchema", () => {
  const item = {
    progressId: "p1",
    user,
    task,
    joinedAt: "2026-12-18T00:00:00.000Z",
    submittedAt: "2026-12-19T00:00:00.000Z",
  };

  test("承認待ちの一覧は通る", () => {
    expect(
      adminSubmissionsResponseSchema.safeParse({ items: [item], truncated: false }).success,
    ).toBe(true);
  });

  test("上限で切ったかどうか（truncated）が要る", () => {
    expect(adminSubmissionsResponseSchema.safeParse({ items: [item] }).success).toBe(false);
  });

  test("ユーザーに運営かどうかが混ざっていても、応答からは落とす", () => {
    const parsed = adminSubmissionsResponseSchema.parse({
      items: [{ ...item, user: { ...user, isAdmin: true } }],
      truncated: false,
    });
    expect(parsed.items[0]?.user).not.toHaveProperty("isAdmin");
  });
});

describe("adminParticipantsResponseSchema", () => {
  const participant = {
    progressId: "p1",
    status: "completed",
    user,
    joinedAt: "2026-12-18T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    grant: { entryId: "e1", points: 10, createdAt: "2026-12-19T00:00:00.000Z" },
    hasSubmission: false,
    quizAttemptCount: 0,
    lastReturn: null,
  };
  const fullTask = { ...task, description: "机と床", status: "open", closedReasons: [] };
  const noReleased = { released: [], releasedTruncated: false };
  const parse = (override: Record<string, unknown>) =>
    adminParticipantsResponseSchema.safeParse({
      task: fullTask,
      participants: [{ ...participant, ...override }],
      truncated: false,
      ...noReleased,
    });

  test("完了には付与を、ほかの状態には null を入れられる", () => {
    expect(parse({}).success).toBe(true);
    expect(parse({ status: "in_progress", grant: null }).success).toBe(true);
  });

  test("外れた人（released）は participants に含めない", () => {
    expect(parse({ status: "released", grant: null }).success).toBe(false);
  });

  test("外れた記録は released に入れ、外れ方は member か admin だけ、理由は null でもよい", () => {
    const item = {
      progressId: "p2",
      user,
      releasedReason: "admin",
      joinedAt: "2026-12-18T00:00:00.000Z",
      releasedAt: "2026-12-19T00:00:00.000Z",
      note: null,
    };
    const withReleased = (fields: Record<string, unknown>) =>
      adminParticipantsResponseSchema.safeParse({
        task: fullTask,
        participants: [],
        truncated: false,
        released: [{ ...item, ...fields }],
        releasedTruncated: false,
      }).success;
    expect(withReleased({})).toBe(true);
    expect(withReleased({ releasedReason: "member" })).toBe(true);
    expect(withReleased({ note: "連絡がつかないため" })).toBe(true);
    expect(withReleased({ releasedReason: "disabled" })).toBe(false);
  });

  test("タスクには募集の状態の理由（closedReasons）が要り、決まった値だけを受け付ける", () => {
    const withTask = (taskFields: Record<string, unknown>) =>
      adminParticipantsResponseSchema.safeParse({
        task: { ...task, description: "机と床", status: "open", ...taskFields },
        participants: [],
        truncated: false,
        ...noReleased,
      }).success;
    expect(withTask({ closedReasons: ["capacity_reached", "deadline_passed"] })).toBe(true);
    expect(withTask({})).toBe(false);
    expect(withTask({ closedReasons: ["full"] })).toBe(false);
  });
});

describe("承認・取り消しの応答", () => {
  test("承認は status が completed", () => {
    const value = { ok: true, progressId: "p1", status: "completed", entry };
    expect(adminApproveResponseSchema.safeParse(value).success).toBe(true);
    expect(adminApproveResponseSchema.safeParse({ ...value, status: "submitted" }).success).toBe(
      false,
    );
  });

  test("取り消しは status が submitted で、点数はマイナス", () => {
    const value = {
      ok: true,
      progressId: "p1",
      status: "submitted",
      entry: { ...entry, points: -10 },
    };
    expect(adminReverseResponseSchema.safeParse(value).success).toBe(true);
  });
});

describe("adminRecentGrantsResponseSchema", () => {
  test("最近の承認は、取り消しに使う付与の行の ID と、付与した時点のタスク名を持つ", () => {
    const item = {
      entryId: "e1",
      points: 10,
      createdAt: "2026-12-19T00:00:00.000Z",
      progressId: "p1",
      taskId: "t1",
      taskTitle: "部室の掃除",
      submissionMethod: "discord",
      user,
    };
    expect(adminRecentGrantsResponseSchema.safeParse({ items: [item] }).success).toBe(true);
    const { entryId: _, ...withoutId } = item;
    expect(adminRecentGrantsResponseSchema.safeParse({ items: [withoutId] }).success).toBe(false);
  });
});

test("非承認の応答は status が released", () => {
  const value = { ok: true, progressId: "p1", status: "released" };
  expect(adminRejectResponseSchema.safeParse(value).success).toBe(true);
  expect(adminRejectResponseSchema.safeParse({ ...value, status: "completed" }).success).toBe(
    false,
  );
});
