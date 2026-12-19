import type { MemberTask, MemberTaskList, Task } from "@app/shared";
import { describe, expect, test } from "vitest";
import { loginAsAdmin, loginAsMember, send, sendJson } from "./helpers";

// メンバー用のタスク API（/api/tasks）の一覧・詳細

/** 運営としてタスクを 1 件作る。一覧・詳細で読むためのデータ */
async function createTask(title: string) {
  const { cookie } = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    {
      title,
      description: "説明",
      rewardPoints: 10,
      status: "open",
      capacity: null,
      closesAt: null,
      type: "growth",
    },
    cookie,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as Task;
}

/** 作成 API の応答から、メンバー向けの一覧・詳細では返さない作成者の ID を除いたもの */
function memberFieldsOf(task: Task) {
  const { createdBy: _createdBy, ...fields } = task;
  return fields;
}

describe("GET /api/tasks（一覧）", () => {
  test("未ログインは 401", async () => {
    const res = await send("GET", "/api/tasks");
    expect(res.status).toBe(401);
  });

  test("メンバーは一覧を見られる", async () => {
    const task = await createTask("一覧に出るタスク");
    const { cookie } = await loginAsMember();
    const res = await send("GET", "/api/tasks", cookie);
    expect(res.status).toBe(200);
    // 同じファイルのほかのテストで作ったタスクも入るので、件数ではなく「含まれる」で確かめる
    // 一覧には参加人数などの項目が足されるので、作成時の項目が含まれるかで確かめる
    const list = (await res.json()) as MemberTaskList;
    expect(list.items).toContainEqual(expect.objectContaining(memberFieldsOf(task)));
  });
});

describe("GET /api/tasks/:taskId（詳細）", () => {
  test("未ログインは 401", async () => {
    const task = await createTask("詳細を見るタスク");
    const res = await send("GET", `/api/tasks/${task.id}`);
    expect(res.status).toBe(401);
  });

  test("メンバーは詳細を見られる", async () => {
    const task = await createTask("詳細を見るタスク");
    const { cookie } = await loginAsMember();
    const res = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject(memberFieldsOf(task));
  });

  test("存在しないタスクは 404", async () => {
    const { cookie } = await loginAsMember();
    const res = await send("GET", "/api/tasks/00000000-0000-4000-8000-000000000000", cookie);
    expect(res.status).toBe(404);
  });
});

describe("種類（type）", () => {
  test("一覧と詳細の応答に type が入る", async () => {
    const task = await createTask("種類を見るタスク");
    expect(task.type).toBe("growth");
    const { cookie } = await loginAsMember();

    const list = (await (await send("GET", "/api/tasks", cookie)).json()) as MemberTaskList;
    expect(list.items.find((t) => t.id === task.id)?.type).toBe("growth");

    const detail = (await (
      await send("GET", `/api/tasks/${task.id}`, cookie)
    ).json()) as MemberTask;
    expect(detail.type).toBe("growth");
  });
});
