import { describe, expect, test } from "vitest";
import { myProgress } from "../test/tasks";
import {
  closesAtLabel,
  conflictMessage,
  isSubdued,
  myStatusLabel,
  participantLabel,
  recruitmentLabel,
} from "./taskDisplay";

test("isSubdued: 募集していなくても、自分が参加中・承認待ちのタスクは控えめにしない", () => {
  expect(isSubdued({ recruitmentStatus: "open", myProgress: null })).toBe(false);
  expect(isSubdued({ recruitmentStatus: "closed", myProgress: null })).toBe(true);
  expect(isSubdued({ recruitmentStatus: "closed", myProgress: myProgress("completed") })).toBe(
    true,
  );
  expect(isSubdued({ recruitmentStatus: "closed", myProgress: myProgress("in_progress") })).toBe(
    false,
  );
  expect(isSubdued({ recruitmentStatus: "closed", myProgress: myProgress("submitted") })).toBe(
    false,
  );
});

test("closesAtLabel は締め切りを日本時間で出し、なければ「なし」", () => {
  expect(closesAtLabel({ closesAt: "2026-12-31T15:30:00.000Z" })).toBe("2027年1月1日 00:30");
  expect(closesAtLabel({ closesAt: null })).toBe("なし");
});

describe("recruitmentLabel", () => {
  test("理由がなければ募集中、満員だけなら満員、それ以外を含めば募集終了", () => {
    expect(recruitmentLabel({ closedReasons: [] })).toBe("募集中");
    expect(recruitmentLabel({ closedReasons: ["capacity_reached"] })).toBe("満員");
    expect(recruitmentLabel({ closedReasons: ["manual"] })).toBe("募集終了");
    expect(recruitmentLabel({ closedReasons: ["deadline_passed", "capacity_reached"] })).toBe(
      "募集終了",
    );
  });
});

test("participantLabel は定員があれば「3 / 5 人」", () => {
  expect(participantLabel({ participantCount: 3, capacity: 5 })).toBe("3 / 5 人");
  expect(participantLabel({ participantCount: 3, capacity: null })).toBe("3 人");
});

test("myStatusLabel", () => {
  expect(myStatusLabel(null)).toBe("未参加");
  expect(myStatusLabel(myProgress("in_progress"))).toBe("参加中");
  expect(myStatusLabel(myProgress("submitted"))).toBe("承認待ち");
  expect(myStatusLabel(myProgress("completed"))).toBe("完了");
});

describe("conflictMessage（409 のエラー名ごとの文）", () => {
  test.each([
    [
      { error: "already_participating", status: "submitted" },
      "すでに参加しています（いまの状態: 承認待ち）。",
    ],
    [{ error: "already_completed" }, "このタスクはすでに完了しています。"],
    [{ error: "not_recruiting", closedReasons: ["manual"] }, "募集が終了しました。"],
    [{ error: "not_recruiting", closedReasons: ["deadline_passed"] }, "締め切りを過ぎました。"],
    [{ error: "not_recruiting", closedReasons: ["capacity_reached"] }, "定員に達しました。"],
    [
      { error: "not_recruiting", closedReasons: ["deadline_passed", "capacity_reached"] },
      "締め切りを過ぎました。定員に達しました。",
    ],
    [{ error: "not_participating" }, "このタスクに参加していません。"],
    [
      { error: "invalid_transition", status: "completed" },
      "いまの状態（完了）では、この操作はできません。",
    ],
  ] as const)("%o", (body, message) => {
    expect(conflictMessage(body)).toBe(message);
  });
});
