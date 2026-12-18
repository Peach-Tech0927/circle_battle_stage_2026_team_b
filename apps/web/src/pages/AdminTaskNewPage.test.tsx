import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AdminTaskNewPage } from "./AdminTaskNewPage";

// 入力チェックと、API に送る本文・成功後のフォームを確かめる。fetch を差し替えて、本物の API には送らない。

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
});

// console.error などの差し替えを、ほかのテストに持ち越さない
afterEach(() => {
  vi.restoreAllMocks();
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
  expect(screen.getByText("＊種類は成長タスクか貢献タスクを選んでください")).toBeTruthy();
  expect(screen.getByLabelText(/タイトル/).getAttribute("aria-invalid")).toBe("true");
  expect(fetchMock).not.toHaveBeenCalled();
});

test("定員が上限を超えると、定員の欄にエラーが出る", async () => {
  renderPage();
  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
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

/** 「定員」や「締め切り日時」のまとまり（fieldset）。説明文の「定員」に引っかからないよう、まとまりの名前で探す */
const group = (name: RegExp) => screen.queryByRole("group", { name });

test("種類は未選択から始まり、成長タスクを選ぶと定員・締め切りの欄が消えて説明が出る", async () => {
  renderPage();
  expect(screen.getByRole("radio", { name: "成長タスク" })).toHaveProperty("checked", false);
  expect(screen.getByRole("radio", { name: "貢献タスク" })).toHaveProperty("checked", false);
  expect(group(/定員/)).not.toBeNull();

  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  expect(group(/定員/)).toBeNull();
  expect(group(/締め切り日時/)).toBeNull();
  expect(screen.getByText("成長タスクは常時解放なので、定員と締め切りはありません")).toBeTruthy();

  // 貢献に戻すと、欄がまた出る
  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
  expect(group(/定員/)).not.toBeNull();
  expect(group(/締め切り日時/)).not.toBeNull();
});

test("成長タスクでは、隠れた定員・締め切りの入力があっても null を送る", async () => {
  // 本文を確かめたいだけなので、応答は 500 にして成功の処理には進ませない
  fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderPage();
  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
  await userEvent.click(within(group(/定員/)!).getByRole("radio", { name: "あり" }));
  await userEvent.type(screen.getByLabelText("定員"), "501");
  await userEvent.click(within(group(/締め切り日時/)!).getByRole("radio", { name: "あり" }));
  await userEvent.type(screen.getByLabelText("締め切り日時"), "2026-12-31T18:00");
  // 入力が本当に入ったことを確かめる（入っていなければ、下の closesAt: null は何も確かめていない）
  expect(screen.getByLabelText("締め切り日時")).toHaveProperty("value", "2026-12-31T18:00");
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "GitHub に README を書く");
  await userEvent.type(screen.getByLabelText(/ポイント/), "10");
  await userEvent.type(screen.getByLabelText(/説明/), "自分のリポジトリに README を足す");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  // 定員 501 は上限を超えているが、成長タスクでは送らないのでエラーにならない
  expect(screen.queryByText("＊定員は500人以下にしてください")).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  const [, init] = fetchMock.mock.calls[0]!;
  expect(JSON.parse(String(init?.body))).toMatchObject({
    type: "growth",
    capacity: null,
    closesAt: null,
  });
});

test("作成に成功すると、種類も未選択に戻る", async () => {
  fetchMock.mockResolvedValue(Response.json({ title: "GitHub に README を書く" }, { status: 201 }));
  renderPage();
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "GitHub に README を書く");
  await userEvent.type(screen.getByLabelText(/ポイント/), "10");
  await userEvent.type(screen.getByLabelText(/説明/), "自分のリポジトリに README を足す");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  expect(await screen.findByText("タスクを作成しました")).toBeTruthy();
  expect(screen.getByRole("radio", { name: "成長タスク" })).toHaveProperty("checked", false);
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "");
  // 未選択に戻ったので、定員・締め切りの欄がまた出る
  expect(group(/定員/)).not.toBeNull();
});

test("成長タスクとして送り、応答を待つあいだに貢献へ戻すと、送っていない定員・締め切りの入力は残る", async () => {
  // 応答を止めておき、待っているあいだに操作する
  let respond: (res: Response) => void = () => {};
  fetchMock.mockImplementation(() => new Promise<Response>((resolve) => (respond = resolve)));
  renderPage();
  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
  await userEvent.click(within(group(/定員/)!).getByRole("radio", { name: "あり" }));
  await userEvent.type(screen.getByLabelText("定員"), "5");
  await userEvent.click(within(group(/締め切り日時/)!).getByRole("radio", { name: "あり" }));
  await userEvent.type(screen.getByLabelText("締め切り日時"), "2026-12-31T18:00");
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "GitHub に README を書く");
  await userEvent.type(screen.getByLabelText(/ポイント/), "10");
  await userEvent.type(screen.getByLabelText(/説明/), "自分のリポジトリに README を足す");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
  respond(Response.json({ title: "GitHub に README を書く" }, { status: 201 }));

  expect(await screen.findByText("タスクを作成しました")).toBeTruthy();
  // 送った項目は空に戻り、書き換えた種類と、送っていない定員・締め切りは残る
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "");
  expect(screen.getByRole("radio", { name: "貢献タスク" })).toHaveProperty("checked", true);
  expect(screen.getByLabelText("定員")).toHaveProperty("value", "5");
  expect(screen.getByLabelText("締め切り日時")).toHaveProperty("value", "2026-12-31T18:00");
});
