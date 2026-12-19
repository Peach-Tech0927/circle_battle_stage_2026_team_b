import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { deferred, me, mockApi, renderApp } from "../../test/fake-api";

// 入力の途中でほかのページへ移ろうとしたときの確認（#78）。お知らせの作成のフォームを、アプリ全体の中で確かめる。
// フォームの「戻る」での確認は、それぞれのフォームのテストにある

const QUESTION = "入力した内容は保存されていません。ページを移ると消えますが、よろしいですか？";
const FORM = "/admin/notifications/new";

function setUp(more: Parameters<typeof mockApi>[0] = {}) {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: { ...me, isAdmin: true } }),
    "GET /api/tasks": () => Response.json({ items: [], truncated: false }),
    ...more,
  });
}

/** 運営のホームからフォームへ移り、タイトルを入れる */
async function openAndType() {
  const app = renderApp("/admin");
  await screen.findByRole("heading", { level: 1 });
  act(() => app.navigate(FORM));
  await userEvent.type(await screen.findByLabelText(/タイトル/), "練習会");
  return app;
}
const question = () => screen.queryByRole("group", { name: QUESTION });
const tasksLink = () => within(screen.getByRole("banner")).getByRole("link", { name: "タスク" });

test("ナビのリンクを押すと、移らずに確かめる。やめると入力が残り、押したリンクへフォーカスが戻る", async () => {
  setUp();
  const app = await openAndType();
  await userEvent.click(tasksLink());

  expect(question()).not.toBeNull();
  expect(document.activeElement?.textContent).toBe(QUESTION);
  expect(app.location()).toBe(FORM);

  await userEvent.click(screen.getByRole("button", { name: "入力を続ける" }));
  expect(question()).toBeNull();
  expect(document.activeElement).toBe(tasksLink());
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "練習会");
});

test("「内容を消して移る」を押すと、押したリンクのページへ移る", async () => {
  setUp();
  const app = await openAndType();
  await userEvent.click(tasksLink());
  await userEvent.click(screen.getByRole("button", { name: "内容を消して移る" }));
  expect(await screen.findByText("タスクはまだありません。")).toBeTruthy();
  expect(app.location()).toBe("/admin/tasks");
});

test("ブラウザの「戻る」でも確かめ、やめたらページの見出しへフォーカスを移す。移ると決めたら前のページへ戻る", async () => {
  setUp();
  const app = await openAndType();
  act(() => (document.activeElement as HTMLElement).blur());
  act(() => app.back());
  await waitFor(() => expect(question()).not.toBeNull());
  expect(app.location()).toBe(FORM);

  await userEvent.keyboard("{Escape}");
  expect(question()).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));

  act(() => app.back());
  await userEvent.click(await screen.findByRole("button", { name: "内容を消して移る" }));
  await waitFor(() => expect(app.location()).toBe("/admin"));
});

test("確認を出したまま、もう一度「戻る」を押しても、やめたら最初にいた場所へフォーカスを戻す", async () => {
  setUp();
  const app = await openAndType();
  const title = screen.getByLabelText(/タイトル/);
  expect(document.activeElement).toBe(title);
  act(() => app.back());
  await waitFor(() => expect(question()).not.toBeNull());
  // 確認の文にフォーカスがある状態で、もう一度戻ろうとする
  expect(document.activeElement?.textContent).toBe(QUESTION);
  await act(async () => app.back());
  expect(question()).not.toBeNull();

  await userEvent.keyboard("{Escape}");
  expect(question()).toBeNull();
  expect(document.activeElement).toBe(title);
});

test("何も入力していなければ、確かめずに移る", async () => {
  setUp();
  const app = renderApp(FORM);
  await screen.findByLabelText(/タイトル/);
  await userEvent.click(tasksLink());
  await waitFor(() => expect(app.location()).toBe("/admin/tasks"));
  expect(question()).toBeNull();
});

test("確認を出しているあいだに投稿が終わったら、止められずに、できたお知らせへ移る", async () => {
  const id = "00000000-0000-4000-8000-0000000000c1";
  const now = "2026-12-19T00:00:00.000Z";
  const saved = { id, title: "練習会", body: "本文", createdAt: now, updatedAt: now };
  const response = deferred<Response>();
  setUp({ "POST /api/admin/notifications": () => response.promise });
  // 移った先の詳細は、この確認では使わない
  vi.spyOn(console, "error").mockImplementation(() => {});
  const app = await openAndType();
  await userEvent.type(screen.getByLabelText(/本文/), "本文");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  await userEvent.click(tasksLink());
  expect(question()).not.toBeNull();

  await act(async () => response.resolve(Response.json(saved, { status: 201 })));
  await waitFor(() => expect(app.location()).toBe(`/notifications/${id}`));
  expect(question()).toBeNull();
});

test("入力の途中でも、ログアウトは止めない", async () => {
  setUp({ "POST /api/auth/logout": () => Response.json({ ok: true }) });
  const app = await openAndType();
  await userEvent.click(screen.getByRole("button", { name: "ログアウト" }));
  await waitFor(() => expect(app.location()).toBe("/login"));
  expect(question()).toBeNull();
});
