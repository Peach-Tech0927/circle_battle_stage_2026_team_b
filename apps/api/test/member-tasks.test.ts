import type { MemberTask, MemberTaskList } from "@app/shared";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type TaskRow, tasks } from "../src/db/schema";
import {
  type LoggedIn,
  insertProgress,
  loginAsAdmin,
  loginAsMember,
  send,
  sendJson,
} from "./helpers";

// メンバー向けの一覧・詳細（GET /api/tasks、GET /api/tasks/:taskId）に足した項目と、
// その募集の判定が、参加の API（POST /api/tasks/:taskId/participation）の条件と食い違わないこと。
// 参加・判定依頼などの操作そのもののテストは participation.test.ts にある

const db = drizzle(env.DB);
const HOUR = 60 * 60 * 1000;
const future = () => new Date(Date.now() + HOUR).toISOString();
const past = () => new Date(Date.now() - HOUR).toISOString();

/**
 * タスクを DB に直接入れる。手動終了・締め切りを過ぎたタスクなど、作成 API では作りにくい状態から始めるため。
 * 既定は、定員・締め切りなしで募集中の貢献タスク
 */
async function insertTask(overrides: Partial<TaskRow> = {}) {
  const creator = await loginAsAdmin();
  const now = new Date().toISOString();
  const [row] = await db
    .insert(tasks)
    .values({
      id: crypto.randomUUID(),
      title: "タスク",
      description: "説明",
      rewardPoints: 10,
      createdBy: creator.user.id,
      createdAt: now,
      updatedAt: now,
      status: "open",
      capacity: null,
      closesAt: null,
      type: "contribution",
      ...overrides,
    })
    .returning();
  if (!row) throw new Error("テスト用のタスクを作れませんでした");
  return { task: row, creator };
}

/** 参加する */
const join = (taskId: string, who: LoggedIn) =>
  sendJson("POST", `/api/tasks/${taskId}/participation`, undefined, who.cookie);

/** 判定をお願いする */
const submit = (taskId: string, who: LoggedIn) =>
  sendJson("POST", `/api/tasks/${taskId}/participation/submission`, undefined, who.cookie);

async function detail(taskId: string, who: LoggedIn) {
  const res = await send("GET", `/api/tasks/${taskId}`, who.cookie);
  expect(res.status).toBe(200);
  return (await res.json()) as MemberTask;
}

const listItem = async (taskId: string, who: LoggedIn) =>
  ((await (await send("GET", "/api/tasks", who.cookie)).json()) as MemberTaskList).items.find(
    (t) => t.id === taskId,
  );

describe("一覧・詳細に足した項目", () => {
  test("参加人数は参加中・承認待ち・完了を数え、外れた人は数えない", async () => {
    const { task } = await insertTask({ capacity: 5 });
    const members = await Promise.all([1, 2, 3, 4].map(() => loginAsMember()));
    const statuses = ["in_progress", "submitted", "completed", "released"] as const;
    await Promise.all(members.map((m, i) => insertProgress(task.id, m.user.id, statuses[i])));

    const viewer = await loginAsMember();
    expect(await detail(task.id, viewer)).toMatchObject({
      participantCount: 3,
      recruitmentStatus: "open",
      closedReasons: [],
    });

    expect(await listItem(task.id, viewer)).toMatchObject({ participantCount: 3 });
  });

  test("参加の API が返した進捗と、詳細の myProgress は同じ", async () => {
    const { task } = await insertTask();
    const member = await loginAsMember();
    const res = await join(task.id, member);
    expect(res.status).toBe(201);
    expect((await detail(task.id, member)).myProgress).toEqual(await res.json());
  });

  test("myProgress は見る人によって変わる", async () => {
    const { task } = await insertTask();
    const [a, b, c] = await Promise.all([loginAsMember(), loginAsMember(), loginAsMember()]);
    expect((await join(task.id, a)).status).toBe(201);
    expect((await join(task.id, b)).status).toBe(201);
    expect((await submit(task.id, b)).status).toBe(200);

    expect((await detail(task.id, a)).myProgress).toMatchObject({ status: "in_progress" });
    expect((await detail(task.id, b)).myProgress).toMatchObject({ status: "submitted" });
    expect((await detail(task.id, c)).myProgress).toBeNull();

    // 一覧でも同じ
    expect((await listItem(task.id, a))?.myProgress).toMatchObject({ status: "in_progress" });
    expect((await listItem(task.id, c))?.myProgress).toBeNull();
  });

  test("外れたあとの myProgress は null、完了は completed", async () => {
    const { task } = await insertTask();
    const [released, completed] = await Promise.all([loginAsMember(), loginAsMember()]);
    await insertProgress(task.id, released.user.id, "released");
    const done = await insertProgress(task.id, completed.user.id, "completed");

    expect((await detail(task.id, released)).myProgress).toBeNull();
    // 形は参加の API が返す自分の進捗と同じ
    expect((await detail(task.id, completed)).myProgress).toEqual({
      id: done.id,
      taskId: task.id,
      status: "completed",
      releasedReason: null,
      createdAt: done.createdAt,
      updatedAt: done.updatedAt,
    });
  });

  test("終了している理由はすべて返す", async () => {
    const { task } = await insertTask({ status: "closed", closesAt: past(), capacity: 1 });
    const member = await loginAsMember();
    await insertProgress(task.id, member.user.id);

    expect(await detail(task.id, member)).toMatchObject({
      recruitmentStatus: "closed",
      closedReasons: ["manual", "deadline_passed", "capacity_reached"],
    });
  });

  // タスクを作るのは運営だけなので、作成者が分かると誰が運営か分かってしまう（#28 の 6 節）。
  // 型の上では消えていても値が残っていないか、パースする前の生の応答で確かめる
  test("一覧・詳細は作成者（createdBy・creator）を返さない", async () => {
    const { task, creator } = await insertTask();
    const member = await loginAsMember();

    const detailRes = await send("GET", `/api/tasks/${task.id}`, member.cookie);
    expect(detailRes.status).toBe(200);
    const detailText = await detailRes.text();
    const listRes = await send("GET", "/api/tasks", member.cookie);
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as { items: Record<string, unknown>[] };
    const item = list.items.find((t) => t.id === task.id);

    for (const body of [JSON.parse(detailText) as Record<string, unknown>, item]) {
      expect(body).toBeDefined();
      expect(body).not.toHaveProperty("createdBy");
      expect(body).not.toHaveProperty("creator");
    }
    // 別の名前の項目にも、作成者の ID や GitHub のユーザー名が混ざっていない
    for (const text of [detailText, JSON.stringify(item)]) {
      expect(text).not.toContain(creator.user.id);
      expect(text).not.toContain(creator.user.githubUsername);
    }
  });

  test("一覧は新しいタスクから並ぶ", async () => {
    const older = await insertTask({ createdAt: "2026-01-01T00:00:00.000Z" });
    const newer = await insertTask({ createdAt: "2026-01-02T00:00:00.000Z" });
    const member = await loginAsMember();
    const list = (await (await send("GET", "/api/tasks", member.cookie)).json()) as MemberTaskList;
    const ids = list.items.map((t) => t.id);
    expect(ids.indexOf(newer.task.id)).toBeLessThan(ids.indexOf(older.task.id));
  });

  test("未ログインは 401", async () => {
    expect((await send("GET", "/api/tasks")).status).toBe(401);
  });
});

describe("募集中の判定と参加の条件", () => {
  // 一覧・詳細の recruitmentStatus（closedReasonsOf）と、参加 API の SQL の条件が食い違わないことを確かめる。
  // どの組み合わせでも「open と出ているときだけ参加でき、closed と出ているときは断られる」
  const cases: [string, Partial<TaskRow>, number][] = [
    ["何の制限もない", {}, 0],
    ["締め切り前", { closesAt: "future" }, 0],
    ["締め切りを過ぎた", { closesAt: "past" }, 0],
    ["定員に空きがある", { capacity: 2 }, 1],
    ["定員ちょうど", { capacity: 2 }, 2],
    ["定員より多い（定員を減らした）", { capacity: 1 }, 2],
    ["手動で終了した", { status: "closed" }, 0],
    ["手動で終了し、定員に空きがある", { status: "closed", capacity: 5 }, 1],
    ["締め切り前で満員", { closesAt: "future", capacity: 1 }, 1],
    ["成長タスク", { type: "growth" }, 3],
  ];

  test.each(cases)("%s", async (_, overrides, participants) => {
    const closesAt =
      overrides.closesAt === "future" ? future() : overrides.closesAt === "past" ? past() : null;
    const { task } = await insertTask({ ...overrides, closesAt });
    for (let i = 0; i < participants; i++) {
      const p = await loginAsMember();
      await insertProgress(task.id, p.user.id);
    }
    const member = await loginAsMember();

    const before = await detail(task.id, member);
    const res = await join(task.id, member);
    expect(res.status).toBe(before.recruitmentStatus === "open" ? 201 : 409);
    // 断られたときの理由も、詳細の closedReasons と同じ
    if (res.status === 409) {
      expect(await res.json()).toEqual({
        ok: false,
        error: "not_recruiting",
        closedReasons: before.closedReasons,
      });
    }
  });
});

describe("締め切りの境界", () => {
  // 時計を止め、締め切りとの差をミリ秒単位で決める。API も同じ実行環境で動くので、同じ時刻を見る。
  // ログインの期限（1 時間）を過ぎないよう、締め切りはいまから 10 分後にする
  afterEach(() => {
    vi.useRealTimers();
  });

  test.each([
    ["1 ミリ秒前は参加できる", -1, 201, "open"],
    ["ちょうどは参加できない", 0, 409, "closed"],
  ] as const)(
    "%s（表示の判定と SQL の条件が一致する）",
    async (_, offsetMs, status, recruitment) => {
      const closesAt = new Date(Date.now() + 10 * 60 * 1000);
      const { task } = await insertTask({ closesAt: closesAt.toISOString() });
      const member = await loginAsMember();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(closesAt.getTime() + offsetMs));

      expect((await detail(task.id, member)).recruitmentStatus).toBe(recruitment);
      const res = await join(task.id, member);
      expect(res.status).toBe(status);
      if (status === 409) {
        expect(await res.json()).toEqual({
          ok: false,
          error: "not_recruiting",
          closedReasons: ["deadline_passed"],
        });
      }
    },
  );
});
