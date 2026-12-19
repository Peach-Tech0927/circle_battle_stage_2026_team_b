import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AdminQuiz } from "@app/shared";
import { afterEach, expect, test, vi } from "vitest";
import { describedText, findResult } from "../../test/result";
import { deferred, me, renderApp } from "../../test/fake-api";
import { T1, mockApiInOrder, taskDetail } from "../../test/tasks";

// クイズの問題の編集（/admin/tasks/:taskId/quiz、#75 の PR 4）。fetch を差し替えて、本物の API には送らない

const admin = { ...me, isAdmin: true };
const QUIZ_PATH = `/api/admin/tasks/${T1}/quiz`;

const quiz = (overrides: Partial<AdminQuiz> = {}): AdminQuiz => ({
  revision: 1,
  questions: [
    { prompt: "1 + 1 は？", choices: ["1", "2", "3"], answerIndex: 1 },
    { prompt: "桃の色は？", choices: ["ピンク", "青"], answerIndex: 0 },
  ],
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...overrides,
});

/** ログイン状態の確認（GET /api/auth/me）に、運営として答える。呼ばれる回数は画面の動きで変わるので多めに用意する */
const asAdmin = () => Array.from({ length: 20 }, () => () => Response.json({ user: admin }));

const task = () =>
  Response.json(
    taskDetail({ id: T1, title: "ももポのクイズ", type: "growth", submissionMethod: "quiz" }),
  );

/** 読み込み（問題とタスク）を times 回分、ほかの応答と一緒に用意する */
function mockPage(
  routes: { get?: (() => Response)[]; put?: ((url: URL) => Response | Promise<Response>)[] } = {},
) {
  const gets = routes.get ?? [() => Response.json(quiz())];
  return mockApiInOrder({
    "GET /api/auth/me": asAdmin(),
    [`GET ${QUIZ_PATH}`]: gets,
    [`GET /api/tasks/${T1}`]: gets.map(() => task),
    [`PUT ${QUIZ_PATH}`]: routes.put ?? [],
  });
}

const question = (n: number) => screen.getByRole("group", { name: `問題 ${n}` });
const promptOf = (n: number) => within(question(n)).getByLabelText(/^問題文/) as HTMLInputElement;
const sentBodies = (fetchMock: ReturnType<typeof mockPage>) =>
  fetchMock.mock.calls
    .filter(([, init]) => init?.method?.toUpperCase() === "PUT")
    .map(([, init]) => JSON.parse(String(init?.body)));

async function openPage() {
  renderApp(`/admin/tasks/${T1}/quiz`);
  await screen.findByRole("heading", { level: 1, name: "クイズの問題を編集: ももポのクイズ" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

test("読み込んだ問題を、正解の選択も含めて入力欄に入れる。戻るリンクと説明を出す", async () => {
  mockPage();
  await openPage();

  expect(screen.getByRole("link", { name: "タスクの管理へ戻る" }).getAttribute("href")).toBe(
    "/admin/tasks",
  );
  expect(
    screen.getByText(
      "保存すると、挑戦中のメンバーには新しい問題が出ます。すでに合格したメンバーのポイントは変わりません。",
    ),
  ).toBeTruthy();
  expect(promptOf(1).value).toBe("1 + 1 は？");
  expect(promptOf(2).value).toBe("桃の色は？");
  const choices = within(question(1)).getAllByRole("textbox", { name: /選択肢/ });
  expect(choices.map((c) => (c as HTMLInputElement).value)).toEqual(["1", "2", "3"]);
  const answer = within(question(1)).getByRole("radio", { name: "正解（選択肢 2）" });
  expect((answer as HTMLInputElement).checked).toBe(true);
  expect(screen.getByRole("button", { name: "保存する" })).toBeTruthy();
});

test("ないタスク・クイズでないタスク（404）は「見つかりません」", async () => {
  mockApiInOrder({
    "GET /api/auth/me": asAdmin(),
    [`GET ${QUIZ_PATH}`]: [() => Response.json({ ok: false, error: "not_found" }, { status: 404 })],
    [`GET /api/tasks/${T1}`]: [task],
  });
  renderApp(`/admin/tasks/${T1}/quiz`);
  expect(
    await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" }),
  ).toBeTruthy();
});

test("ID の形でない URL は、API を呼ばずに「見つかりません」", async () => {
  const fetchMock = mockApiInOrder({ "GET /api/auth/me": asAdmin() });
  renderApp("/admin/tasks/..%2Fx/quiz");
  expect(
    await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" }),
  ).toBeTruthy();
  expect(fetchMock.mock.calls.some(([input]) => String(input).includes("/quiz"))).toBe(false);
});

test("保存すると版と問題を送り、成功を知らせる。返ってきた版で続けて保存できる", async () => {
  const fetchMock = mockPage({
    put: [
      () =>
        Response.json(
          quiz({
            revision: 2,
            questions: [{ ...quiz().questions[0]!, prompt: "2 + 2 は？" }, quiz().questions[1]!],
          }),
        ),
      () => Response.json(quiz({ revision: 3 })),
    ],
  });
  await openPage();

  await userEvent.clear(promptOf(1));
  await userEvent.type(promptOf(1), "2 + 2 は？");
  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  const result = await findResult("クイズの問題を保存しました");
  expect(describedText(result)).toContain("続けて編集することもできます。");

  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  await waitFor(() => expect(sentBodies(fetchMock)).toHaveLength(2));
  const [first, second] = sentBodies(fetchMock);
  expect(first).toEqual({
    revision: 1,
    questions: [
      { prompt: "2 + 2 は？", choices: ["1", "2", "3"], answerIndex: 1 },
      { prompt: "桃の色は？", choices: ["ピンク", "青"], answerIndex: 0 },
    ],
  });
  expect(second.revision).toBe(2);
});

test("送信中にもう一度押しても、重ねて送らない", async () => {
  const response = deferred<Response>();
  const fetchMock = mockPage({ put: [() => response.promise] });
  await openPage();
  const save = screen.getByRole("button", { name: "保存する" });
  await userEvent.click(save);
  expect(save.textContent).toBe("保存中…");
  await userEvent.click(save);
  response.resolve(Response.json(quiz({ revision: 2 })));
  await findResult("クイズの問題を保存しました");
  expect(sentBodies(fetchMock)).toHaveLength(1);
});

test("入力の誤りは送らずに項目の下に出し、要約のリンクからその欄へ移る", async () => {
  const fetchMock = mockPage();
  await openPage();

  await userEvent.clear(promptOf(2));
  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  const result = await findResult("クイズの問題を保存できませんでした");
  expect(sentBodies(fetchMock)).toEqual([]);
  expect(promptOf(2).getAttribute("aria-invalid")).toBe("true");
  expect(describedText(promptOf(2))).toContain("問題文を入力してください");

  await userEvent.click(within(result).getByRole("link", { name: /問題文/ }));
  expect(document.activeElement).toBe(promptOf(2));
});

test("API が返した項目のエラー（400）も、問題の位置の入力欄に出す", async () => {
  mockPage({
    put: [
      () =>
        Response.json(
          {
            ok: false,
            error: "invalid_input",
            issues: [
              {
                code: "custom",
                path: ["questions", 1, "choices", 0],
                message: "選択肢に使えない文字があります",
              },
            ],
          },
          { status: 400 },
        ),
    ],
  });
  await openPage();
  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  await findResult("クイズの問題を保存できませんでした");
  const choice = within(question(2)).getByRole("textbox", { name: "選択肢 1" });
  expect(choice.getAttribute("aria-invalid")).toBe("true");
  expect(describedText(choice)).toContain("選択肢に使えない文字があります");
});

test("ほかの運営が先に編集していたら（409）、入力を残して理由を出し、読み直すと最新の問題になる", async () => {
  const fetchMock = mockPage({
    get: [
      () => Response.json(quiz()),
      () =>
        Response.json(
          quiz({
            revision: 2,
            questions: [{ prompt: "最新の問題", choices: ["a", "b"], answerIndex: 1 }],
          }),
        ),
    ],
    put: [
      () => Response.json({ ok: false, error: "edit_conflict" }, { status: 409 }),
      () => Response.json(quiz({ revision: 3 })),
    ],
  });
  await openPage();

  await userEvent.clear(promptOf(1));
  await userEvent.type(promptOf(1), "直しかけ");
  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  const result = await findResult("クイズの問題を保存できませんでした");
  expect(describedText(result)).toContain(
    "ほかの運営が先に編集しました。最新の問題を読み込み直してください。",
  );
  // 入力は捨てない
  expect(promptOf(1).value).toBe("直しかけ");

  await userEvent.click(screen.getByRole("button", { name: "最新の問題を読み込み直す" }));
  await waitFor(() => expect(promptOf(1).value).toBe("最新の問題"));
  expect(screen.queryByRole("group", { name: "問題 2" })).toBeNull();
  expect(screen.queryByRole("button", { name: "最新の問題を読み込み直す" })).toBeNull();
  // 押したボタンが消えたので、見出しへフォーカスが移っている
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { level: 1, name: "クイズの問題を編集: ももポのクイズ" }),
  );

  // 読み直した版で保存する
  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  await findResult("クイズの問題を保存しました");
  expect(sentBodies(fetchMock)[1]?.revision).toBe(2);
});

test("問題を上へ・下へ並べ替えられる。動かした問題のボタンへフォーカスが移り、並べた順で送る", async () => {
  const fetchMock = mockPage({ put: [() => Response.json(quiz({ revision: 2 }))] });
  await openPage();

  // 端の問題のボタンは押せない（aria-disabled）が、フォーカスの行き先として残す
  expect(screen.getByRole("button", { name: "上へ（問題 1）" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  expect(screen.getByRole("button", { name: "下へ（問題 2）" }).getAttribute("aria-disabled")).toBe(
    "true",
  );

  await userEvent.click(screen.getByRole("button", { name: "下へ（問題 1）" }));
  expect(promptOf(1).value).toBe("桃の色は？");
  expect(promptOf(2).value).toBe("1 + 1 は？");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "下へ（問題 2）" }));
  // 正解の選択も問題と一緒に動く
  expect(
    (within(question(2)).getByRole("radio", { name: "正解（選択肢 2）" }) as HTMLInputElement)
      .checked,
  ).toBe(true);

  // 端で押しても動かない
  await userEvent.click(screen.getByRole("button", { name: "下へ（問題 2）" }));
  expect(promptOf(2).value).toBe("1 + 1 は？");

  await userEvent.click(screen.getByRole("button", { name: "上へ（問題 2）" }));
  expect(promptOf(1).value).toBe("1 + 1 は？");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "上へ（問題 1）" }));
  await userEvent.click(screen.getByRole("button", { name: "下へ（問題 1）" }));

  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  await findResult("クイズの問題を保存しました");
  expect(sentBodies(fetchMock)[0]?.questions.map((q: { prompt: string }) => q.prompt)).toEqual([
    "桃の色は？",
    "1 + 1 は？",
  ]);
});

test("作成画面と同じく、問題の追加・削除ができる", async () => {
  const fetchMock = mockPage({ put: [() => Response.json(quiz({ revision: 2 }))] });
  await openPage();
  await userEvent.click(screen.getByRole("button", { name: "この問題を削除（問題 1）" }));
  expect(screen.queryByRole("group", { name: "問題 2" })).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "問題を追加" }));
  await userEvent.type(promptOf(2), "新しい問題");
  const choices = within(question(2)).getAllByRole("textbox", { name: /選択肢/ });
  await userEvent.type(choices[0]!, "はい");
  await userEvent.type(choices[1]!, "いいえ");
  await userEvent.click(within(question(2)).getByRole("radio", { name: "正解（選択肢 1）" }));
  await userEvent.click(screen.getByRole("button", { name: "保存する" }));
  await findResult("クイズの問題を保存しました");
  expect(sentBodies(fetchMock)[0]?.questions).toEqual([
    { prompt: "桃の色は？", choices: ["ピンク", "青"], answerIndex: 0 },
    { prompt: "新しい問題", choices: ["はい", "いいえ"], answerIndex: 0 },
  ]);
});
