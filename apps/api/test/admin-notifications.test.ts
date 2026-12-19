import { env } from "cloudflare:workers";
import { describe, expect, test } from "vitest";
import { MAX_BODY_BYTES } from "../src/body-limit";
import {
  catchUpNotifications,
  insertNotification,
  loginAsAdmin,
  loginAsMember,
  request,
  send,
  sendJson,
} from "./helpers";
import { insertTask } from "./points-helpers";

// 運営が手で書くお知らせの作成・編集・削除（/api/admin/notifications、#61）

/** どこにもない ID */
const missingId = "00000000-0000-4000-8000-000000000000";

const validInput = { title: "部会のお知らせ", body: "来週は休みです。\nhttps://example.com" };

type Announcement = {
  id: string;
  title: string;
  body: string;
  createdAt: string;
  updatedAt: string;
};

async function create(cookie: string, input: unknown = validInput) {
  return sendJson("POST", "/api/admin/notifications", input, cookie);
}

async function createOk(cookie: string): Promise<Announcement> {
  const res = await create(cookie);
  expect(res.status).toBe(201);
  return (await res.json()) as Announcement;
}

const rowOf = (id: string) =>
  env.DB.prepare(
    "SELECT kind, recipient_id, task_id, title, body, points, created_by, created_at, updated_at FROM notifications WHERE id = ?",
  )
    .bind(id)
    .first();

/** 自動の通知（タスクの公開）を 1 件入れる */
async function insertAutomatic() {
  const task = await insertTask("公開");
  return insertNotification({ kind: "task_published", taskId: task.id, title: task.title });
}

describe("権限", () => {
  test.each([
    ["POST", "/api/admin/notifications"],
    ["PATCH", `/api/admin/notifications/${missingId}`],
    ["DELETE", `/api/admin/notifications/${missingId}`],
  ] as const)("%s %s は未ログイン 401・メンバー 403", async (method, path) => {
    const member = await loginAsMember();
    for (const [cookie, status] of [
      [undefined, 401],
      [member.cookie, 403],
    ] as const) {
      const res =
        method === "DELETE"
          ? await send("DELETE", path, cookie)
          : await sendJson(method, path, validInput, cookie);
      expect(res.status).toBe(status);
    }
  });
});

describe("POST /api/admin/notifications（作成）", () => {
  test("201 で DB に入った行を返し、書いた運営は返さない。書いた本人の既読の行も入る", async () => {
    const admin = await loginAsAdmin();
    const body = await createOk(admin.cookie);
    expect(body).toEqual({
      id: expect.any(String),
      title: validInput.title,
      body: validInput.body,
      createdAt: expect.any(String),
      updatedAt: body.createdAt,
    });
    expect(await rowOf(body.id)).toEqual({
      kind: "announcement",
      recipient_id: null,
      task_id: null,
      title: validInput.title,
      body: validInput.body,
      points: null,
      created_by: admin.user.id,
      created_at: body.createdAt,
      updated_at: body.createdAt,
    });
    const read = await env.DB.prepare(
      "SELECT user_id FROM notification_reads WHERE notification_id = ?",
    )
      .bind(body.id)
      .all();
    expect(read.results).toEqual([{ user_id: admin.user.id }]);
  });

  test("タイトルと本文は taskText と同じく整えて保存する（前後の空白、本文の改行）", async () => {
    const admin = await loginAsAdmin();
    const res = await create(admin.cookie, { title: "  部会  ", body: "a\r\nb" });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ title: "部会", body: "a\nb" });
  });

  test.each([
    ["タイトルが空", { ...validInput, title: "" }, ["title"]],
    ["タイトルが 51 文字", { ...validInput, title: "あ".repeat(51) }, ["title"]],
    ["本文が 3001 文字", { ...validInput, body: "あ".repeat(3001) }, ["body"]],
    ["本文がない", { title: "t" }, ["body"]],
  ])("%s なら 400 invalid_input で、項目が分かる", async (_, input, paths) => {
    const admin = await loginAsAdmin();
    const res = await create(admin.cookie, input);
    expect(res.status).toBe(400);
    const json = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(json.error).toBe("invalid_input");
    expect(json.issues.map((issue) => issue.path[0])).toEqual(paths);
  });

  test("知らない項目（kind・createdBy）は 400", async () => {
    const admin = await loginAsAdmin();
    for (const extra of [{ kind: "approved" }, { createdBy: "x" }]) {
      expect((await create(admin.cookie, { ...validInput, ...extra })).status).toBe(400);
    }
  });

  test.each([
    ["Content-Type なし", undefined],
    ["text/plain", "text/plain"],
  ])("本文が JSON でない（%s）なら 415 で、何も作られない", async (_, contentType) => {
    const admin = await loginAsAdmin();
    const title = `415-${crypto.randomUUID().slice(0, 8)}`;
    const res = await request("/api/admin/notifications", {
      method: "POST",
      headers: { Cookie: admin.cookie, ...(contentType ? { "Content-Type": contentType } : {}) },
      body: new TextEncoder().encode(JSON.stringify({ ...validInput, title })),
    });
    expect(res.status).toBe(415);
    expect(await res.json()).toEqual({ ok: false, error: "unsupported_media_type" });
    const row = await env.DB.prepare("SELECT id FROM notifications WHERE title = ?")
      .bind(title)
      .first();
    expect(row).toBeNull();
  });

  test("本文が上限を超えると 413 payload_too_large", async () => {
    const admin = await loginAsAdmin();
    const json = JSON.stringify(validInput);
    const res = await request("/api/admin/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: json.slice(0, -1) + " ".repeat(MAX_BODY_BYTES) + "}",
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: "payload_too_large" });
  });

  test("JSON として読めない本文は 400 invalid_json", async () => {
    const admin = await loginAsAdmin();
    const res = await request("/api/admin/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: admin.cookie },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_json" });
  });

  test("ほかのサイトからの POST は 403 bad_origin", async () => {
    const admin = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/notifications", validInput, admin.cookie, {
      Origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
  });
});

describe("PATCH /api/admin/notifications/:id（編集）", () => {
  test("ほかの運営が書いたものも編集でき、updated_at が進み、読んだ人を未読に戻さない", async () => {
    const writer = await loginAsAdmin();
    const editor = await loginAsAdmin();
    const member = await loginAsMember();
    await catchUpNotifications(member.user.id);
    const created = await createOk(writer.cookie);
    await request(`/api/notifications/${created.id}/read`, {
      method: "POST",
      headers: { Cookie: member.cookie },
    });
    // 作成と同じミリ秒にならないよう、少し待つ
    await new Promise((resolve) => setTimeout(resolve, 5));

    const res = await sendJson(
      "PATCH",
      `/api/admin/notifications/${created.id}`,
      { title: "変更後", body: "本文も変更" },
      editor.cookie,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Announcement;
    expect(body).toMatchObject({
      id: created.id,
      title: "変更後",
      body: "本文も変更",
      createdAt: created.createdAt,
    });
    expect(body.updatedAt > created.updatedAt).toBe(true);
    expect(await rowOf(created.id)).toMatchObject({ created_by: writer.user.id });
    const count = await send("GET", "/api/notifications/unread-count", member.cookie);
    expect(await count.json()).toEqual({ count: 0 });
  });

  test("タイトルだけの部分更新は 400（両方必須）", async () => {
    const admin = await loginAsAdmin();
    const created = await createOk(admin.cookie);
    const res = await sendJson(
      "PATCH",
      `/api/admin/notifications/${created.id}`,
      { title: "だけ" },
      admin.cookie,
    );
    expect(res.status).toBe(400);
    expect(await rowOf(created.id)).toMatchObject({ title: validInput.title });
  });

  test("自動の通知とない ID は 404 で、自動の通知は変わらない", async () => {
    const admin = await loginAsAdmin();
    const automatic = await insertAutomatic();
    for (const id of [automatic.id, missingId]) {
      const res = await sendJson(
        "PATCH",
        `/api/admin/notifications/${id}`,
        validInput,
        admin.cookie,
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
    expect(await rowOf(automatic.id)).toMatchObject({ kind: "task_published", title: "公開" });
  });
});

describe("DELETE /api/admin/notifications/:id（削除）", () => {
  test("204 で行ごと消え、既読の行も消える", async () => {
    const admin = await loginAsAdmin();
    const created = await createOk(admin.cookie);
    const res = await send("DELETE", `/api/admin/notifications/${created.id}`, admin.cookie);
    expect(res.status).toBe(204);
    expect(await rowOf(created.id)).toBeNull();
    const reads = await env.DB.prepare(
      "SELECT count(*) AS n FROM notification_reads WHERE notification_id = ?",
    )
      .bind(created.id)
      .first<{ n: number }>();
    expect(reads?.n).toBe(0);
    // 2 回目はもうない
    expect(
      (await send("DELETE", `/api/admin/notifications/${created.id}`, admin.cookie)).status,
    ).toBe(404);
  });

  test("自動の通知とない ID は 404 で、自動の通知は消えない", async () => {
    const admin = await loginAsAdmin();
    const automatic = await insertAutomatic();
    for (const id of [automatic.id, missingId]) {
      const res = await send("DELETE", `/api/admin/notifications/${id}`, admin.cookie);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ ok: false, error: "not_found" });
    }
    expect(await rowOf(automatic.id)).not.toBeNull();
  });
});
