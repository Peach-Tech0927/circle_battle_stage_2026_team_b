import type { Task } from "@app/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test, vi } from "vitest";
import {
  insertGrant,
  insertProgress,
  insertReversal,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
  sendJson,
} from "./helpers";
import { freezeTime } from "./points-helpers";
import { MAX_BODY_BYTES } from "../src/body-limit";
import { progress, tasks } from "../src/db/schema";
import { isForeignKeyError } from "../src/tasks/admin-routes";

// 運営用のタスク API（/api/admin/tasks）の作成・編集・削除

const DAY = 24 * 60 * 60 * 1000;
/** いまから days 日後（UTC のミリ秒付き ISO 8601）。締め切りは作成時にいまより後でないと断られるので、いまからの相対で作る */
const daysLater = (days: number) => new Date(Date.now() + days * DAY).toISOString();

const validInput = {
  title: "部室の掃除",
  description: "机と床をきれいにする",
  rewardPoints: 100,
  status: "open",
  capacity: 3,
  closesAt: daysLater(7),
  type: "contribution",
};

/** 成長タスクの入力。常時解放なので定員と締め切りは null */
const growthInput = { ...validInput, type: "growth", capacity: null, closesAt: null };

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

  test("成長タスクを作ると、type が保存されて応答に入る", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, growthInput);
    expect(task).toMatchObject({ type: "growth", capacity: null, closesAt: null });

    const row = await env.DB.prepare("SELECT type FROM tasks WHERE id = ?")
      .bind(task.id)
      .first<{ type: string }>();
    expect(row?.type).toBe("growth");
  });

  test.each([
    ["real（作成画面では選べない）", { type: "real" }],
    ["不正な値", { type: "event" }],
    ["未指定", { type: undefined }],
  ])("type が %s なら 400", async (_, override) => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/tasks", { ...validInput, ...override }, cookie);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path[0])).toEqual(["type"]);
  });

  test.each([
    ["定員", { capacity: 3 }, "capacity"],
    ["締め切り", { closesAt: daysLater(7) }, "closesAt"],
  ])("成長タスクに%sを付けると 400 で、どの項目かが返る", async (_, override, path) => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/tasks", { ...growthInput, ...override }, cookie);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path[0])).toEqual([path]);
  });

  test.each([
    ["いまより前", () => new Date(Date.now() - DAY).toISOString()],
    ["2000 年 1 月 1 日", () => "2000-01-01T00:00:00.000Z"],
  ])("締め切りが%sなら 400 で、締め切りのエラーが返り、タスクは作られない", async (_, closesAt) => {
    const { cookie } = await loginAsAdmin();
    const title = `過去の締め切り ${crypto.randomUUID()}`;
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...validInput, title, closesAt: closesAt() },
      cookie,
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      ok: false,
      error: "invalid_input",
      issues: [
        {
          code: "custom",
          path: ["closesAt"],
          message: "締め切りは現在より後の日時にしてください",
        },
      ],
    });
    const row = await env.DB.prepare("SELECT id FROM tasks WHERE title = ?").bind(title).first();
    expect(row).toBeNull();
  });

  test("締め切りの年が 2000 年より前なら 400", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      "/api/admin/tasks",
      { ...validInput, closesAt: "0000-01-01T00:00:00.000Z" },
      cookie,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: string[]; message: string }[] };
    expect(body.issues).toEqual([
      expect.objectContaining({
        path: ["closesAt"],
        message: "締め切り日時は2000年以降にしてください",
      }),
    ]);
  });

  test("タイトル・説明は前後の空白を取り、NFC に正規化して保存する", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, {
      ...validInput,
      title: "  Cafe\u0301の掃除\u3000",
      description: "1. 机\r\n2. 床",
    });
    expect(task).toMatchObject({ title: "Caf\u00e9の掃除", description: "1. 机\n2. 床" });
    const row = await env.DB.prepare("SELECT title, description FROM tasks WHERE id = ?")
      .bind(task.id)
      .first();
    expect(row).toEqual({ title: "Caf\u00e9の掃除", description: "1. 机\n2. 床" });
  });

  test.each([
    ["Content-Type なし", undefined],
    ["text/plain", "text/plain"],
    ["application/x-www-form-urlencoded", "application/x-www-form-urlencoded"],
  ])("本文が JSON でない（%s）なら 415 で、タスクは作られない", async (_, contentType) => {
    const { cookie } = await loginAsAdmin();
    const title = `415 ${crypto.randomUUID()}`;
    const res = await request("/api/admin/tasks", {
      method: "POST",
      headers: { Cookie: cookie, ...(contentType ? { "Content-Type": contentType } : {}) },
      // 文字列の本文には text/plain が自動で付くので、Content-Type なしを試せるようバイト列で送る
      body: new TextEncoder().encode(JSON.stringify({ ...validInput, title })),
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ ok: false, error: "unsupported_media_type" });
    const row = await env.DB.prepare("SELECT id FROM tasks WHERE title = ?").bind(title).first();
    expect(row).toBeNull();
  });

  test("Content-Type に charset が付いていても JSON として受け付ける", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await request("/api/admin/tasks", {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(validInput),
    });
    expect(res.status).toBe(201);
  });

  test("Content-Type が違っても、未ログインは 401・メンバーは 403 が先に返る", async () => {
    const member = await loginAsMember();
    for (const [cookie, status] of [
      [undefined, 401],
      [member.cookie, 403],
    ] as const) {
      const res = await request("/api/admin/tasks", {
        method: "POST",
        headers: { "Content-Type": "text/plain", ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify(validInput),
      });
      expect(res.status).toBe(status);
    }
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

describe("本文の大きさの上限", () => {
  /** 指定のバイト数まで空白で埋めた、正しい作成の入力。JSON の空白は無視されるので、中身は validInput と同じ */
  const padded = (bytes: number) => {
    const json = JSON.stringify(validInput);
    const jsonBytes = new TextEncoder().encode(json).length;
    return json.slice(0, -1) + " ".repeat(bytes - jsonBytes) + "}";
  };

  /** 本文を読みながら少しずつ渡す。Content-Length を付けないので、上限は読んだ量で確かめる経路になる */
  const streamOf = (text: string) => {
    const bytes = new TextEncoder().encode(text);
    return new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 16 * 1024) {
          controller.enqueue(bytes.subarray(i, i + 16 * 1024));
        }
        controller.close();
      },
    });
  };

  const expectTooLarge = async (res: Response) => {
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: "payload_too_large" });
  };

  test("上限ちょうどの正しい入力は作成できる", async () => {
    const { cookie } = await loginAsAdmin();
    const body = padded(MAX_BODY_BYTES);
    expect(new TextEncoder().encode(body).length).toBe(MAX_BODY_BYTES);
    const res = await request("/api/admin/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: streamOf(body),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject(validInput);
  });

  test("Content-Length が上限を超えていたら、本文を読まずに 413", async () => {
    const { cookie } = await loginAsAdmin();
    const body = padded(MAX_BODY_BYTES + 1);
    const res = await request("/api/admin/tasks", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(MAX_BODY_BYTES + 1),
        Cookie: cookie,
      },
      body,
    });
    await expectTooLarge(res);
  });

  test("Content-Length がなくても、読んだ本文が上限を超えたら 413", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await request("/api/admin/tasks", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: streamOf(padded(MAX_BODY_BYTES + 1)),
    });
    await expectTooLarge(res);
  });

  test("編集も、上限を超えたら 413 で、タスクは変わらない", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const { type: _type, ...editable } = validInput;
    const res = await request(`/api/admin/tasks/${task.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: streamOf(
        JSON.stringify({ ...editable, description: "あ".repeat(MAX_BODY_BYTES / 3 + 1) }),
      ),
    });
    await expectTooLarge(res);
    const detail = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await detail.json()).toMatchObject({ description: validInput.description });
  });
});

describe("PATCH /api/admin/tasks/:taskId（編集）", () => {
  // 編集では種類を送らない
  const { type: _type, ...editable } = validInput;
  const edited = { ...editable, title: "部室の大掃除", capacity: null, closesAt: null };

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
    const { cookie, user } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, edited, cookie);
    expect(res.status).toBe(200);
    // 運営向けの応答には作成者（createdBy）が残る
    expect(await res.json()).toMatchObject({
      ...edited,
      id: task.id,
      createdAt: task.createdAt,
      createdBy: user.id,
    });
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

  test("type を送ると 400 で、種類は変わらない", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { ...edited, type: "growth" },
      cookie,
    );
    expect(res.status).toBe(400);
    // 知らない項目のエラーは、項目ではなく本文全体（path が空）に付き、keys に名前が入る
    const body = (await res.json()) as { error: string; issues: { keys?: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues).toContainEqual(expect.objectContaining({ keys: ["type"] }));

    const after = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await after.json()).toMatchObject({ type: "contribution", title: validInput.title });
  });

  test.each([
    ["定員", { capacity: 3 }, ["capacity"]],
    ["締め切り", { closesAt: daysLater(7) }, ["closesAt"]],
    ["定員と締め切り", { capacity: 3, closesAt: daysLater(7) }, ["capacity", "closesAt"]],
  ])("成長タスクに%sを入れると 400 で、タスクは変わらない", async (_, override, paths) => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, growthInput);
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { ...edited, ...override },
      cookie,
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path[0])).toEqual(paths);

    const after = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await after.json()).toMatchObject({ title: validInput.title, capacity: null });
  });

  test("成長タスクも、定員・締め切りなしなら編集でき、種類はそのまま", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, growthInput);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, edited, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ...edited, type: "growth" });
  });

  test("編集では締め切りを過去にでき（その場で締め切る）、メンバーには締め切り後として見える", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const past = new Date(Date.now() - DAY).toISOString();
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { ...edited, closesAt: past },
      cookie,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ closesAt: past });

    const after = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await after.json()).toMatchObject({ closedReasons: ["deadline_passed"] });
  });

  test("編集でも、締め切りの年が 2000 年より前なら 400", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { ...edited, closesAt: "1999-12-31T23:59:59.999Z" },
      cookie,
    );
    expect(res.status).toBe(400);
  });

  test("本文が JSON でなければ 415 で、タスクは変わらない", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const res = await request(`/api/admin/tasks/${task.id}`, {
      method: "PATCH",
      headers: { Cookie: cookie, "Content-Type": "text/plain" },
      body: JSON.stringify(edited),
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ ok: false, error: "unsupported_media_type" });
    const after = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await after.json()).toMatchObject({ title: validInput.title });
  });

  test("貢献タスクには、これまでどおり定員と締め切りを入れられる", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, { ...validInput, capacity: null, closesAt: null });
    const withLimits = { ...edited, capacity: 5, closesAt: daysLater(30) };
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, withLimits, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ...withLimits, type: "contribution" });
  });
});

describe("PATCH /api/admin/tasks/:taskId（部分更新）", () => {
  /** API を通さずに DB の行を読む。省いた項目が変わっていないかを全項目で確かめるため */
  async function rowOf(taskId: string) {
    const [row] = await drizzle(env.DB).select().from(tasks).where(eq(tasks.id, taskId));
    return row;
  }

  test("1 項目だけ送ると、その項目と更新日時だけが変わり、ほかの項目はそのまま", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const before = await rowOf(task.id);
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { title: "新しい名前" },
      cookie,
    );
    expect(res.status).toBe(200);
    const after = await rowOf(task.id);
    expect(after).toEqual({ ...before, title: "新しい名前", updatedAt: after?.updatedAt });
    expect(await res.json()).toEqual(after);
    // 定員と締め切りが入ったタスクで、省いた定員・締め切りが null にならない
    expect(after).toMatchObject({ capacity: 3, closesAt: validInput.closesAt });
  });

  test.each([
    ["定員", { capacity: null }],
    ["締め切り", { closesAt: null }],
  ])("%sに null を送ると「なし」に戻り、ほかの項目はそのまま", async (_, override) => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const before = await rowOf(task.id);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, override, cookie);
    expect(res.status).toBe(200);
    const after = await rowOf(task.id);
    expect(after).toEqual({ ...before, ...override, updatedAt: after?.updatedAt });
  });

  test("何も送らない {} は 400 で、タスクは変わらない", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const before = await rowOf(task.id);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, {}, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await rowOf(task.id)).toEqual(before);
  });

  test.each([
    { type: "growth" },
    { foo: "x" },
    { title: "x", type: "growth" },
    { title: "x", foo: 1 },
  ])("知らない項目や type（%o）は 400 で、タスクは変わらない", async (body) => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const before = await rowOf(task.id);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, body, cookie);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await rowOf(task.id)).toEqual(before);
  });

  test.each([
    ["定員", { capacity: 5 }, ["capacity"]],
    ["締め切り", { closesAt: daysLater(7) }, ["closesAt"]],
  ])("成長タスクに%sだけを送ると、今の値と合わせて確かめて 400", async (_, body, paths) => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, growthInput);
    const before = await rowOf(task.id);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, body, cookie);
    expect(res.status).toBe(400);
    const resBody = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(resBody.error).toBe("invalid_input");
    expect(resBody.issues.map((issue) => issue.path[0])).toEqual(paths);
    expect(await rowOf(task.id)).toEqual(before);
  });

  test.each([
    ["定員", { capacity: null }],
    ["締め切り", { closesAt: null }],
  ])(
    "成長タスクに%sの null だけを送るのは 200（今の値と合わせても「なし」のまま）",
    async (_, body) => {
      const { cookie } = await loginAsAdmin();
      const task = await createTask(cookie, growthInput);
      const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, body, cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ type: "growth", capacity: null, closesAt: null });
    },
  );

  test("成長タスクでも、タイトルだけなら編集できる（今の定員・締め切りは null のまま）", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie, growthInput);
    const res = await sendJson(
      "PATCH",
      `/api/admin/tasks/${task.id}`,
      { title: "毎日の練習" },
      cookie,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      title: "毎日の練習",
      type: "growth",
      capacity: null,
      closesAt: null,
    });
  });

  test("1 項目だけでも、締め切りは過去にできる（その場で締め切る）", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const past = new Date(Date.now() - DAY).toISOString();
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, { closesAt: past }, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ closesAt: past, capacity: 3 });
  });

  test("定員は今の参加人数より少なくもでき、満員として募集が止まる", async () => {
    // 定員を参加人数より減らすことを断る決まりはない（満員として新しい参加が止まるだけ）
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const m1 = await loginAsMember();
    const m2 = await loginAsMember();
    await insertProgress(task.id, m1.user.id);
    await insertProgress(task.id, m2.user.id);
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, { capacity: 1 }, cookie);
    expect(res.status).toBe(200);
    const detail = await send("GET", `/api/tasks/${task.id}`, cookie);
    expect(await detail.json()).toMatchObject({
      participantCount: 2,
      closedReasons: ["capacity_reached"],
    });
  });

  test("ない ID は 1 項目だけでも 404", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("PATCH", `/api/admin/tasks/${missingId}`, { title: "x" }, cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test("更新日時は、同じミリ秒に続けて編集しても前の値より進む", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    freezeTime(task.updatedAt);
    try {
      const first = await sendJson(
        "PATCH",
        `/api/admin/tasks/${task.id}`,
        { title: "1 回目" },
        cookie,
      );
      const firstTask = (await first.json()) as Task;
      const second = await sendJson(
        "PATCH",
        `/api/admin/tasks/${task.id}`,
        { title: "2 回目" },
        cookie,
      );
      const secondTask = (await second.json()) as Task;
      expect(firstTask.updatedAt > task.updatedAt).toBe(true);
      expect(secondTask.updatedAt > firstTask.updatedAt).toBe(true);
      expect(Date.parse(secondTask.updatedAt) - Date.parse(task.updatedAt)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("更新日時が未来になっていても、編集すると前の値より進む", async () => {
    const { cookie } = await loginAsAdmin();
    const task = await createTask(cookie);
    const future = "2999-01-01T00:00:00.000Z";
    await drizzle(env.DB).update(tasks).set({ updatedAt: future }).where(eq(tasks.id, task.id));
    const res = await sendJson("PATCH", `/api/admin/tasks/${task.id}`, { title: "x" }, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ updatedAt: "2999-01-01T00:00:00.001Z" });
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
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test("進捗があっても台帳に記録がなければ 204 で、進捗も一緒に消える", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const other = await loginAsMember();
    const task = await createTask(admin.cookie);
    await insertProgress(task.id, member.user.id, "submitted");
    await insertProgress(task.id, other.user.id, "released");

    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie);
    expect(res.status).toBe(204);
    expect(await countRows(task.id)).toEqual({ tasks: 0, progress: 0 });
  });

  test("台帳に記録があれば 409 で、タスクも進捗も残る", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const other = await loginAsMember();
    const task = await createTask(admin.cookie);
    const granted = await insertProgress(task.id, member.user.id, "completed");
    await insertGrant(granted);
    // 記録のない進捗も、記録のある進捗と一緒に残る（一部だけ消さない）
    await insertProgress(task.id, other.user.id);

    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ ok: false, error: "has_point_entries" });
    expect(await countRows(task.id)).toEqual({ tasks: 1, progress: 2 });
  });

  test("付与を取り消して合計 0 点でも、記録があるので 409", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await createTask(admin.cookie);
    const reverted = await insertProgress(task.id, member.user.id, "submitted");
    await insertReversal(await insertGrant(reverted));

    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie);
    expect(res.status).toBe(409);
    expect(await countRows(task.id)).toEqual({ tasks: 1, progress: 1 });
  });

  test("ほかのタスクの台帳の記録は、削除を止めない", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await createTask(admin.cookie);
    const otherTask = await createTask(admin.cookie);
    await insertProgress(task.id, member.user.id);
    await insertGrant(await insertProgress(otherTask.id, member.user.id, "completed"));

    const res = await send("DELETE", `/api/admin/tasks/${task.id}`, admin.cookie);
    expect(res.status).toBe(204);
    expect(await countRows(task.id)).toEqual({ tasks: 0, progress: 0 });
    expect(await countRows(otherTask.id)).toEqual({ tasks: 1, progress: 1 });
  });
});

// 削除の条件は SQL に入っているので、API からは外部キー違反を起こせない。
// そこで、判定の関数に本物の D1 のエラー（drizzle の batch 経由）を渡して確かめる
describe("isForeignKeyError", () => {
  test("drizzle の batch で外部キーに止められたエラーを見分ける", async () => {
    const admin = await loginAsAdmin();
    const member = await loginAsMember();
    const task = await createTask(admin.cookie);
    const granted = await insertProgress(task.id, member.user.id, "completed");
    await insertGrant(granted);

    const db = drizzle(env.DB);
    const error = await db.batch([db.delete(progress).where(eq(progress.id, granted.id))]).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect(isForeignKeyError(error)).toBe(true);
  });

  test("ほかのエラーは外部キー違反として扱わない", () => {
    expect(isForeignKeyError(new Error("CHECK constraint failed: tasks_title_length"))).toBe(false);
    expect(isForeignKeyError("FOREIGN KEY constraint failed")).toBe(false);
  });
});

/** そのタスクの行と、そのタスクの進捗の行が DB にいくつ残っているか */
async function countRows(taskId: string) {
  return env.DB.prepare(
    "SELECT (SELECT count(*) FROM tasks WHERE id = ?1) AS tasks, (SELECT count(*) FROM progress WHERE task_id = ?1) AS progress",
  )
    .bind(taskId)
    .first<{ tasks: number; progress: number }>();
}
