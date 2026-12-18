import type { Task } from "@app/shared";
import { describe, expect, test } from "vitest";
import { loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";

// 運営用のタスク API（/api/admin/tasks）の作成・編集・削除

const validInput = {
  title: "部室の掃除",
  description: "机と床をきれいにする",
  rewardPoints: 100,
  status: "open",
  capacity: 3,
  closesAt: "2026-12-31T09:00:00.000Z",
};

/** 運営としてタスクを 1 件作り、その中身を返す */
async function createTask(cookie: string, input: Record<string, unknown> = validInput) {
  const res = await sendJson("POST", "/api/admin/tasks", input, cookie);
  expect(res.status).toBe(201);
  return (await res.json()) as Task;
}

/** どこにもない ID。UUID の形はしているので、ID の形ではなく「ない」ことで 404 になる */
const missingId = "00000000-0000-4000-8000-000000000000";

describe("POST /api/admin/tasks（作成）", () => {
  test("未ログインは 401", async () => {
    const res = await sendJson("POST", "/api/admin/tasks", validInput);
    expect(res.status).toBe(401);
  });

  test("メンバーは 403", async () => {
    const { cookie } = await loginAsMember();
    const res = await sendJson("POST", "/api/admin/tasks", validInput, cookie);
    expect(res.status).toBe(403);
  });

  test("運営は作成でき、201 と作ったタスクが返る", async () => {
    const { user, cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    expect(task).toMatchObject({ ...validInput, createdBy: user.id });
    expect(task.id).toEqual(expect.any(String));
    expect(task.createdAt).toBe(task.updatedAt);
  });

  test("不正な入力は 400 で、どの項目が悪いかが返る", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...validInput, title: "あ".repeat(51) },
      cookie,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path[0])).toEqual(["title"]);
  });

  test("JSON として読めない本文は 400", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await request("/api/admin/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_json" });
  });

  test("ほかのサイトからの書き込み（Origin が違う）は 403", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/tasks", validInput, cookie, {
      Origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "bad_origin" });
  });
});

describe("PATCH /api/admin/tasks/:taskId（編集）", () => {
  const edited = { ...validInput, title: "部室の大掃除", capacity: null, closesAt: null };

  test("未ログインは 401", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, edited);
    expect(res.status).toBe(401);
  });

  test("メンバーは 403", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await createTask(admin.cookie);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, edited, member.cookie);
    expect(res.status).toBe(403);
  });

  test("運営は編集でき、200 と編集後のタスクが返る", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, edited, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ...edited, id: task.id, createdAt: task.createdAt });
  });

  test("存在しないタスクは 404", async () => {
    const { cookie } = await loginAsAdmin();
    // 本文が正しくないと先に 400 になるので、正しい本文で送る
    const res = await sendJson("PATCH", `/api/admin/tasks/${missingId}`, edited, cookie);
    expect(res.status).toBe(404);
  });

  test("不正な入力は 400 で、タスクは変わらない", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { ...edited, rewardPoints: 0 },
      cookie,
    );
    expect(res.status).toBe(400);

    const after = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await after.json()).toMatchObject({ title: validInput.title, rewardPoints: 100 });
  });
});

describe("DELETE /api/admin/tasks/:taskId（削除）", () => {
  test("未ログインは 401", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await send("DELETE", `/api/admin/tasks/${task.id}`);
    expect(res.status).toBe(401);
  });

  test("メンバーは 403", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await createTask(admin.cookie);
    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, member.cookie);
    expect(res.status).toBe(403);
  });

  test("運営は削除でき、204 が返り、そのあとは見つからない", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, cookie);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const after = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(after.status).toBe(404);
  });

  test("存在しないタスクは 404", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await send("DELETE", `/api/admin/tasks/${missingId}`, cookie);
    expect(res.status).toBe(404);
  });
});
