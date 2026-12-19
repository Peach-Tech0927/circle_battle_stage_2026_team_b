import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { describedText, findResult } from "../../test/result";
import { AdminTaskNewPage } from "./AdminTaskNewPage";

// タスクの作成画面の、クイズの問題の入力（#75 の PR 3）。fetch を差し替えて、本物の API には送らない

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPage() {
  // 入力の途中で離れるときの確認（useBlocker）を使うので、data router の中に置く
  const router = createMemoryRouter([{ path: "/admin/tasks/new", element: <AdminTaskNewPage /> }], {
    initialEntries: ["/admin/tasks/new"],
  });
  render(<RouterProvider router={router} />);
}

/** 成長タスクでクイズを選び、タスクの項目を埋める */
async function chooseQuiz() {
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.click(screen.getByRole("radio", { name: "クイズ" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "ももポのクイズ");
  await userEvent.type(screen.getByLabelText(/ポイント/), "15");
  await userEvent.type(screen.getByLabelText(/^説明/), "全問正解で完了");
}

const questionsGroup = () => screen.queryByRole("group", { name: /^問題※必須/ });
const question = (n: number) => screen.getByRole("group", { name: `問題 ${n}` });
const sentBody = () => JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));

test("クイズを選んだときだけ、提出のしかたの下に問題の枠を出す。最初は 1 問で、削除は出さない", async () => {
  renderPage();
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  expect(questionsGroup()).toBeNull();
  await userEvent.click(screen.getByRole("radio", { name: "クイズ" }));
  const frame = questionsGroup()!;
  expect(frame).toBeTruthy();
  expect(
    screen.getByRole("group", { name: /提出のしかた/ }).compareDocumentPosition(frame) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(within(frame).getAllByRole("group", { name: /^問題 \d+$/ })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: /この問題を削除/ })).toBeNull();
  // 選択肢は 2 個で、削除は出さない
  expect(within(question(1)).getAllByRole("textbox", { name: /選択肢/ })).toHaveLength(2);
  expect(within(question(1)).queryByRole("button", { name: /^削除/ })).toBeNull();

  await userEvent.click(screen.getByRole("radio", { name: "サイトで提出" }));
  expect(questionsGroup()).toBeNull();
});

test("選択肢は 4 個まで、問題は 10 問まで追加できる。削除もできる", async () => {
  renderPage();
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.click(screen.getByRole("radio", { name: "クイズ" }));

  const addChoice = () => within(question(1)).queryByRole("button", { name: /選択肢を追加/ });
  await userEvent.click(addChoice()!);
  // 追加した選択肢へフォーカスが移る
  expect(document.activeElement).toBe(
    within(question(1)).getByRole("textbox", { name: "選択肢 3" }),
  );
  await userEvent.click(addChoice()!);
  expect(within(question(1)).getAllByRole("textbox", { name: /選択肢/ })).toHaveLength(4);
  expect(addChoice()).toBeNull();
  await userEvent.click(within(question(1)).getByRole("button", { name: "削除（選択肢 4）" }));
  expect(within(question(1)).getAllByRole("textbox", { name: /選択肢/ })).toHaveLength(3);

  for (let i = 0; i < 9; i++) {
    await userEvent.click(screen.getByRole("button", { name: "問題を追加" }));
  }
  expect(screen.getAllByRole("group", { name: /^問題 \d+$/ })).toHaveLength(10);
  expect(screen.queryByRole("button", { name: "問題を追加" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "この問題を削除（問題 10）" }));
  expect(screen.getAllByRole("group", { name: /^問題 \d+$/ })).toHaveLength(9);
  expect(screen.getByRole("button", { name: "問題を追加" })).toBeTruthy();
});

test("空の問題のまま投稿すると、各入力欄の下にエラーを出し、API は呼ばない", async () => {
  renderPage();
  await chooseQuiz();
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  const result = await findResult("タスクを作成できませんでした");
  expect(describedText(result)).toContain("入力内容を確認してください");
  const q1 = question(1);
  expect(describedText(within(q1).getByLabelText(/問題文/))).toContain("問題文を入力してください");
  expect(describedText(within(q1).getByRole("textbox", { name: "選択肢 1" }))).toContain(
    "選択肢を入力してください",
  );
  expect(q1.textContent).toContain("＊正解を選んでください");
  expect(fetchMock).not.toHaveBeenCalled();

  // 要約のリンクから、エラーのある最初の入力欄へ移る
  await userEvent.click(within(result).getByRole("link", { name: "問題文を入力してください" }));
  expect(document.activeElement).toBe(within(q1).getByLabelText(/問題文/));

  // 直し始めた項目のエラーは消す
  await userEvent.type(within(q1).getByLabelText(/問題文/), "1 + 1 は？");
  expect(q1.textContent).not.toContain("問題文を入力してください");
});

test("問題と正解を入れて投稿すると、quiz を送る", async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderPage();
  await chooseQuiz();
  const q1 = question(1);
  await userEvent.type(within(q1).getByLabelText(/問題文/), "1 + 1 は？");
  await userEvent.type(within(q1).getByRole("textbox", { name: "選択肢 1" }), "1");
  await userEvent.type(within(q1).getByRole("textbox", { name: "選択肢 2" }), "2");
  await userEvent.click(within(q1).getByRole("radio", { name: "正解（選択肢 2）" }));
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  expect(sentBody()).toMatchObject({
    type: "growth",
    submissionMethod: "quiz",
    quiz: { questions: [{ prompt: "1 + 1 は？", choices: ["1", "2"], answerIndex: 1 }] },
  });
});

test("正解に選んだ選択肢より前を消すと、正解の位置を詰める", async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderPage();
  await chooseQuiz();
  const q1 = question(1);
  await userEvent.type(within(q1).getByLabelText(/問題文/), "どれ？");
  await userEvent.click(within(q1).getByRole("button", { name: /選択肢を追加/ }));
  for (const [n, text] of [
    [1, "a"],
    [2, "b"],
    [3, "c"],
  ] as const) {
    await userEvent.type(within(q1).getByRole("textbox", { name: `選択肢 ${n}` }), text);
  }
  await userEvent.click(within(q1).getByRole("radio", { name: "正解（選択肢 3）" }));
  await userEvent.click(within(q1).getByRole("button", { name: "削除（選択肢 1）" }));
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  expect(sentBody().quiz).toEqual({
    questions: [{ prompt: "どれ？", choices: ["b", "c"], answerIndex: 1 }],
  });
});

test("クイズ以外を選んでいるときは、隠れた問題の入力を送らない", async () => {
  fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderPage();
  await chooseQuiz();
  await userEvent.type(within(question(1)).getByLabelText(/問題文/), "1 + 1 は？");
  await userEvent.click(screen.getByRole("radio", { name: "サイトで提出" }));
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  expect(sentBody().submissionMethod).toBe("site");
  expect(sentBody()).not.toHaveProperty("quiz");
});

test("API が問題を断ったら、その入力欄の下にエラーを出す", async () => {
  fetchMock.mockResolvedValue(
    Response.json(
      {
        ok: false,
        error: "invalid_input",
        issues: [
          {
            code: "custom",
            path: ["quiz", "questions", 0, "choices", 1],
            message: "選択肢に使えない文字が含まれています",
          },
        ],
      },
      { status: 400 },
    ),
  );
  renderPage();
  await chooseQuiz();
  const q1 = question(1);
  await userEvent.type(within(q1).getByLabelText(/問題文/), "1 + 1 は？");
  await userEvent.type(within(q1).getByRole("textbox", { name: "選択肢 1" }), "1");
  await userEvent.type(within(q1).getByRole("textbox", { name: "選択肢 2" }), "2");
  await userEvent.click(within(q1).getByRole("radio", { name: "正解（選択肢 1）" }));
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  await findResult("タスクを作成できませんでした");
  const choice = within(q1).getByRole("textbox", { name: "選択肢 2" });
  expect(choice.getAttribute("aria-invalid")).toBe("true");
  expect(describedText(choice)).toContain("選択肢に使えない文字が含まれています");
});
