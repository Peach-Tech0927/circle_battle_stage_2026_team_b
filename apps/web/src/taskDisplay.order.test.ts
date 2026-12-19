import type { MemberTask } from "@app/shared";
import { expect, test } from "vitest";
import { memberTask, myProgress } from "../test/tasks";
import { sortForAdmin, sortForMember } from "./taskDisplay";

// 一覧の並び。募集していないタスクを後ろに回し、それぞれの中は API の順のままにする

const full: Partial<MemberTask> = {
  recruitmentStatus: "closed",
  closedReasons: ["capacity_reached"],
};
const tasks = [
  memberTask({ id: "終了", recruitmentStatus: "closed", closedReasons: ["manual"] }),
  memberTask({ id: "募集中1" }),
  memberTask({ id: "満員で参加中", ...full, myProgress: myProgress("in_progress") }),
  memberTask({ id: "満員で完了", ...full, myProgress: myProgress("completed") }),
  memberTask({ id: "募集中2" }),
];
const ids = (list: MemberTask[]) => list.map((task) => task.id);

test("メンバーの一覧では、自分が取り組んでいるタスクは満員でも前に残る", () => {
  expect(ids(sortForMember(tasks))).toEqual([
    "募集中1",
    "満員で参加中",
    "募集中2",
    "終了",
    "満員で完了",
  ]);
});

test("運営の一覧では、自分の参加に関わらず、募集していないタスクを後ろに回す", () => {
  expect(ids(sortForAdmin(tasks))).toEqual([
    "募集中1",
    "募集中2",
    "終了",
    "満員で参加中",
    "満員で完了",
  ]);
});
