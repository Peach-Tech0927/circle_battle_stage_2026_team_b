import type { Task } from "@app/shared";
import { act, fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { T1, taskDetail } from "../../test/tasks";

// 運営のタスクの編集（/admin/tasks/:taskId/edit、#78）。フォームの中身は作成（AdminTaskNewPage）と同じなので、編集だけの動きを確かめる

const EDIT = `/admin/tasks/${T1}/edit`;
const GET_TASK = `GET /api/tasks/${T1}`;
const PATCH_TASK = `PATCH /api/admin/tasks/${T1}`;
const asAdmin = {
  "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }),
};

/** 保存したあとのタスク（PATCH の応答） */
function saved(overrides: Partial<Task> = {}): Task {
  return {
    id: T1,
    title: "部室の掃除",
    description: "机と床をきれいにする",
    rewardPoints: 10,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    status: "open",
    capacity: 5,
    closesAt: "2026-12-31T09:00:00.000Z",
    type: "contribution",
    submissionMethod: "discord",
    createdBy: "admin-1",
    ...overrides,
  };
}

const detail = () =>
  Response.json(
    taskDetail({ capacity: 5, closesAt: "2026-12-31T09:00:00.000Z", participantCount: 3 }),
  );

/** PATCH で送った本文（送った順） */
function sentBodies(fetchMock: ReturnType<typeof mockApi>): unknown[] {
  return fetchMock.mock.calls
    .filter(([, init]) => init?.method?.toUpperCase() === "PATCH")
    .map(([, init]) => JSON.parse(String(init?.body)));
}

async function openEdit() {
  const app = renderApp(EDIT);
  await screen.findByLabelText(/タイトル/);
  return app;
}

async function retype(label: RegExp | string, value: string) {
  await userEvent.clear(screen.getByLabelText(label));
  if (value !== "") await userEvent.type(screen.getByLabelText(label), value);
}

const save = () => userEvent.click(screen.getByRole("button", { name: "保存" }));

test("いまの内容を入れた状態で開く。締め切りは日本時間にし、種類は変えられない", async () => {
  mockApi({ ...asAdmin, [GET_TASK]: detail });
  await openEdit();
  expect(screen.getByRole("heading", { level: 1, name: "タスクを編集" })).toBeTruthy();
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "部室の掃除");
  expect(screen.getByLabelText(/ポイント/)).toHaveProperty("value", "10");
  expect(screen.getByLabelText(/説明/)).toHaveProperty("value", "机と床をきれいにする");
  expect(screen.getByLabelText("締め切り日時")).toHaveProperty("value", "2026-12-31T18:00");
  expect(screen.getByLabelText("定員")).toHaveProperty("value", "5");
  expect(describedText(screen.getByLabelText("定員"))).toContain("いまの参加人数（3 人）");
  expect(screen.getByText("貢献タスク")).toBeTruthy();
  expect(screen.queryByRole("radio", { name: "貢献タスク" })).toBeNull();
});

test("変えた項目だけを送り、保存された内容を出す。続けて保存しても、同じ内容は送らない", async () => {
  const fetchMock = mockApi({
    ...asAdmin,
    [GET_TASK]: detail,
    [PATCH_TASK]: () => Response.json(saved({ title: "部室の大掃除" })),
  });
  await openEdit();
  await retype(/タイトル/, " 部室の大掃除 ");
  await save();

  const result = await findResult("タスクを更新しました");
  expect(sentBodies(fetchMock)).toEqual([{ title: "部室の大掃除" }]);
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "部室の大掃除");
  expect(within(result).getByRole("link", { name: "タスクを見る" }).getAttribute("href")).toBe(
    `/tasks/${T1}`,
  );

  await save();
  expect(describedText(await findResult("タスクを更新できませんでした"))).toContain(
    "変更した項目がありません",
  );
  expect(sentBodies(fetchMock)).toHaveLength(1);
});

test("定員と締め切りは「なし」に戻せる（null を送る）", async () => {
  const fetchMock = mockApi({
    ...asAdmin,
    [GET_TASK]: detail,
    [PATCH_TASK]: () => Response.json(saved({ capacity: null, closesAt: null })),
  });
  await openEdit();
  for (const name of [/締め切り日時/, /定員/]) {
    await userEvent.click(
      within(screen.getByRole("group", { name })).getByRole("radio", { name: "なし" }),
    );
  }
  await save();
  await findResult("タスクを更新しました");
  expect(sentBodies(fetchMock)).toEqual([{ capacity: null, closesAt: null }]);
});

test("締め切りは過去にもでき、UTC に直して送る", async () => {
  const fetchMock = mockApi({
    ...asAdmin,
    [GET_TASK]: detail,
    [PATCH_TASK]: () => Response.json(saved({ closesAt: "2026-01-01T00:00:00.000Z" })),
  });
  await openEdit();
  expect(screen.getByLabelText("締め切り日時").getAttribute("min")).toBeNull();
  fireEvent.change(screen.getByLabelText("締め切り日時"), {
    target: { value: "2026-01-01T09:00" },
  });
  await save();
  await findResult("タスクを更新しました");
  expect(sentBodies(fetchMock)).toEqual([{ closesAt: "2026-01-01T00:00:00.000Z" }]);
});

test("秒まである締め切りは、触らなければ送らない", async () => {
  const fetchMock = mockApi({
    ...asAdmin,
    [GET_TASK]: () => Response.json(taskDetail({ closesAt: "2026-12-31T09:00:30.500Z" })),
    [PATCH_TASK]: () => Response.json(saved({ rewardPoints: 20 })),
  });
  await openEdit();
  await retype(/ポイント/, "20");
  await save();
  await findResult("タスクを更新しました");
  expect(sentBodies(fetchMock)).toEqual([{ rewardPoints: 20 }]);
});

test("成長タスクでは、定員と締め切りの欄を出さない", async () => {
  mockApi({ ...asAdmin, [GET_TASK]: () => Response.json(taskDetail({ type: "growth" })) });
  await openEdit();
  expect(screen.getByText("成長タスク")).toBeTruthy();
  expect(screen.queryByRole("group", { name: /定員/ })).toBeNull();
  expect(screen.queryByRole("group", { name: /締め切り日時/ })).toBeNull();
});

test("必須の項目を空にすると、エラーを出して送らない", async () => {
  const fetchMock = mockApi({ ...asAdmin, [GET_TASK]: detail });
  await openEdit();
  await retype(/ポイント/, "");
  await save();
  const result = await findResult("タスクを更新できませんでした");
  expect(within(result).getByRole("link", { name: "ポイントを入力してください" })).toBeTruthy();
  expect(sentBodies(fetchMock)).toHaveLength(0);
});

test("応答を待つあいだは重ねて送らず、そのあいだに書き換えた項目は残す", async () => {
  const response = deferred<Response>();
  const fetchMock = mockApi({
    ...asAdmin,
    [GET_TASK]: detail,
    [PATCH_TASK]: () => response.promise,
  });
  await openEdit();
  await retype(/タイトル/, "大掃除");
  await save();
  await userEvent.click(screen.getByRole("button", { name: "保存中…" }));
  expect(sentBodies(fetchMock)).toHaveLength(1);
  await retype(/タイトル/, "もっと大掃除");
  await act(async () => response.resolve(Response.json(saved({ title: "大掃除" }))));
  await findResult("タスクを更新しました");
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "もっと大掃除");
});

describe("保存できなかったとき", () => {
  test.each([
    [409, { ok: false, error: "edit_conflict" }, "ほかの運営が同時に編集しました"],
    [404, { ok: false, error: "not_found" }, "このタスクは見つかりませんでした"],
    [429, { ok: false, error: "rate_limited" }, "操作が多すぎます"],
  ])("%i なら、理由を伝え、入力は残す", async (status, body, message) => {
    mockApi({
      ...asAdmin,
      [GET_TASK]: detail,
      [PATCH_TASK]: () => Response.json(body, { status }),
    });
    await openEdit();
    await retype(/タイトル/, "大掃除");
    await save();
    expect(describedText(await findResult("タスクを更新できませんでした"))).toContain(message);
    expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "大掃除");
  });
});

describe("戻る", () => {
  test("変えていなければ、確かめずに戻る。URL を直接開いていたら、そのタスクの参加者の画面へ移る", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockApi({
      ...asAdmin,
      [GET_TASK]: detail,
      [`GET /api/admin/tasks/${T1}/participants`]: () => new Response(null, { status: 500 }),
    });
    const { location } = await openEdit();
    await userEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(location()).toBe(`/admin/tasks/${T1}/participants`);
  });

  test("変えていれば、消えてよいかを確かめる", async () => {
    mockApi({ ...asAdmin, [GET_TASK]: detail });
    const { location } = await openEdit();
    await userEvent.type(screen.getByLabelText(/タイトル/), "を頼む");
    await userEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByRole("button", { name: "内容を消して移る" })).toBeTruthy();
    expect(location()).toBe(EDIT);
  });
});

test("タスクがなければ「見つかりません」を出す", async () => {
  mockApi({ ...asAdmin, [GET_TASK]: () => Response.json({ ok: false }, { status: 404 }) });
  renderApp(EDIT);
  expect(await screen.findByRole("heading", { name: "タスクが見つかりません" })).toBeTruthy();
});

test("URL の ID が ID の形でなければ、API を呼ばずに「見つかりません」を出す", async () => {
  const fetchMock = mockApi(asAdmin);
  renderApp("/admin/tasks/..%2F..%2Fme/edit");
  expect(await screen.findByRole("heading", { name: "タスクが見つかりません" })).toBeTruthy();
  expect(callsTo(fetchMock, "/api/me")).toHaveLength(0);
  expect(fetchMock.mock.calls.filter(([input]) => String(input).includes("/tasks"))).toHaveLength(
    0,
  );
});

test("運営でない人が開くと、メンバー画面へ戻される", async () => {
  mockApi({});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { location } = renderApp(EDIT);
  await vi.waitFor(() => expect(location()).toBe("/"));
});
