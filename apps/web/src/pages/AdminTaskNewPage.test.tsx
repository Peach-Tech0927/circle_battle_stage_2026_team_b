import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { AdminTaskNewPage } from "./AdminTaskNewPage";

// API を呼ぶ前の入力チェックだけを確かめる。fetch を差し替えて、呼ばれないことも見る。

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
});

function renderPage() {
  // useNavigate などを使うので、ルーターの中に置く
  render(
    <MemoryRouter>
      <AdminTaskNewPage />
    </MemoryRouter>,
  );
}

test("空のまま投稿すると、必須の項目にエラーが出て、API は呼ばない", async () => {
  renderPage();
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  expect(screen.getByRole("alert").textContent).toContain("入力内容を確認してください");
  expect(screen.getByText("＊タイトルを入力してください")).toBeTruthy();
  expect(screen.getByText("＊説明を入力してください")).toBeTruthy();
  expect(screen.getByLabelText(/タイトル/).getAttribute("aria-invalid")).toBe("true");
  expect(fetchMock).not.toHaveBeenCalled();
});

test("定員が上限を超えると、定員の欄にエラーが出る", async () => {
  renderPage();
  await userEvent.type(screen.getByLabelText(/タイトル/), "部室の掃除");
  await userEvent.type(screen.getByLabelText(/ポイント/), "100");
  await userEvent.type(screen.getByLabelText(/説明/), "机と床をきれいにする");
  // 「定員」のまとまりの中の「あり」を選ぶ（締め切り日時にも「あり」がある）
  await userEvent.click(
    within(screen.getByRole("group", { name: /定員/ })).getByRole("radio", { name: "あり" }),
  );
  await userEvent.type(screen.getByLabelText("定員"), "501");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  expect(screen.getByText("＊定員は500人以下にしてください")).toBeTruthy();
  expect(screen.queryByText("＊タイトルを入力してください")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});
