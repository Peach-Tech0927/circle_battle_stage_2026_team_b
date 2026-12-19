import type { MemberTaskDetail } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test } from "vitest";
import { type Handler, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { T1, callsOf, mockApiInOrder, myProgress, taskDetail } from "../../test/tasks";

// タスク詳細の「あなたの状態」の、クイズ（#75）の部分。fetch を差し替えて、本物の API には送らない。

const quiz = {
  revision: 1,
  questions: [
    { prompt: "1 + 1 は？", choices: ["1", "2", "3"] },
    { prompt: "桃の色は？", choices: ["ピンク", "青"] },
  ],
};

const quizTask = (overrides: Partial<MemberTaskDetail> = {}) =>
  taskDetail({ type: "growth", submissionMethod: "quiz", title: "クイズのタスク", ...overrides });
const ok = (task: MemberTaskDetail) => () => Response.json(task);
const answered = (passed: boolean, correctCount: number) => () =>
  Response.json({
    passed,
    correctCount,
    questionCount: 2,
    progress: myProgress(passed ? "completed" : "in_progress"),
  });
const ANSWER = `POST /api/tasks/${T1}/participation/quiz-answers`;

async function openWith(task: MemberTaskDetail, more: Record<string, Handler[]> = {}) {
  const { [`GET /api/tasks/${T1}`]: gets = [], ...rest } = more;
  const fetchMock = mockApiInOrder({ [`GET /api/tasks/${T1}`]: [ok(task), ...gets], ...rest });
  renderApp(`/tasks/${T1}`);
  await screen.findByRole("heading", { level: 1, name: task.title });
  return fetchMock;
}

/** 送った回答の本文 */
function answerBody(fetchMock: Awaited<ReturnType<typeof openWith>>) {
  const call = fetchMock.mock.calls.find(([input]) => String(input).includes("quiz-answers"));
  return JSON.parse(String(call?.[1]?.body));
}

const question = (n: number) => screen.getByRole("group", { name: new RegExp(`問題 ${n}`) });

describe("参加の前", () => {
  test("ふつうは「挑戦する」を出す", async () => {
    await openWith(quizTask());
    expect(screen.getByRole("button", { name: "挑戦する" })).toBeTruthy();
    expect(document.body.textContent).toContain("クイズ");
  });

  test("自分で作ったクイズなら、ボタンの代わりに挑戦できないことを出す", async () => {
    await openWith(quizTask({ ownQuiz: true }));
    expect(screen.queryByRole("button", { name: "挑戦する" })).toBeNull();
    expect(screen.getByText("自分で作ったクイズには挑戦できません。")).toBeTruthy();
  });

  test("挑戦を始めると、全問正解で完了になることを伝える", async () => {
    await openWith(quizTask(), {
      [`POST /api/tasks/${T1}/participation`]: [() => Response.json(myProgress(), { status: 201 })],
      [`GET /api/tasks/${T1}`]: [ok(quizTask({ myProgress: myProgress(), quiz }))],
    });
    await userEvent.click(screen.getByRole("button", { name: "挑戦する" }));
    expect(describedText(await findResult("挑戦を始めました"))).toContain(
      "全問正解で完了になります",
    );
  });
});

describe("参加中", () => {
  const inProgress = () => quizTask({ myProgress: myProgress(), quiz });

  test("案内と、問題ごとに問題文と選択肢のラジオを出す。「判定をお願いする」は出さない", async () => {
    await openWith(inProgress());
    expect(document.body.textContent).toContain("全問正解で完了になります");
    expect(
      within(question(1))
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual(["1", "2", "3"]);
    expect(question(2).textContent).toContain("桃の色は？");
    expect(screen.getByRole("button", { name: "回答する" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "辞退する" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "判定をお願いする" })).toBeNull();
  });

  test("答えていない問題があれば、その問題にエラーを出して送らない", async () => {
    const fetchMock = await openWith(inProgress());
    await userEvent.click(within(question(1)).getByRole("radio", { name: "2" }));
    await userEvent.click(screen.getByRole("button", { name: "回答する" }));
    expect(describedText(question(2))).toContain("答えを選んでください");
    expect(describedText(question(1))).not.toContain("答えを選んでください");
    expect(document.activeElement).toBe(within(question(2)).getByRole("radio", { name: "ピンク" }));
    expect(callsOf(fetchMock)).not.toContain(ANSWER);
  });

  test("不合格なら正解の数を出し、選んだ答えは残す", async () => {
    const fetchMock = await openWith(inProgress(), {
      [ANSWER]: [answered(false, 1)],
      [`GET /api/tasks/${T1}`]: [ok(inProgress())],
    });
    await userEvent.click(within(question(1)).getByRole("radio", { name: "2" }));
    await userEvent.click(within(question(2)).getByRole("radio", { name: "青" }));
    await userEvent.click(screen.getByRole("button", { name: "回答する" }));

    expect(describedText(await findResult("全問正解ではありませんでした"))).toContain(
      "2 問中 1 問正解でした。もう一度答えられます。",
    );
    expect(answerBody(fetchMock)).toEqual({ revision: 1, answers: [1, 1] });
    expect(within(question(1)).getByRole("radio", { name: "2" })).toHaveProperty("checked", true);
    expect(within(question(2)).getByRole("radio", { name: "青" })).toHaveProperty("checked", true);
    expect(
      screen.getAllByText("2 問中 1 問正解でした。もう一度答えられます。").length,
    ).toBeGreaterThan(0);
  });

  test("全問正解なら、完了の表示になる", async () => {
    await openWith(inProgress(), {
      [ANSWER]: [answered(true, 2)],
      [`GET /api/tasks/${T1}`]: [ok(quizTask({ myProgress: myProgress("completed") }))],
    });
    await userEvent.click(within(question(1)).getByRole("radio", { name: "2" }));
    await userEvent.click(within(question(2)).getByRole("radio", { name: "ピンク" }));
    await userEvent.click(screen.getByRole("button", { name: "回答する" }));

    expect(await findResult("全問正解しました")).toBeTruthy();
    expect(await screen.findByText("全問正解しました。お疲れさまでした。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "回答する" })).toBeNull();
  });

  test("問題が更新されていたら、そのことを出して新しい問題に差し替える", async () => {
    const updated = {
      revision: 2,
      questions: [{ prompt: "新しい問題", choices: ["はい", "いいえ"] }],
    };
    await openWith(inProgress(), {
      [ANSWER]: [() => Response.json({ ok: false, error: "quiz_changed" }, { status: 409 })],
      [`GET /api/tasks/${T1}`]: [ok(quizTask({ myProgress: myProgress(), quiz: updated }))],
    });
    await userEvent.click(within(question(1)).getByRole("radio", { name: "2" }));
    await userEvent.click(within(question(2)).getByRole("radio", { name: "ピンク" }));
    await userEvent.click(screen.getByRole("button", { name: "回答する" }));

    expect(describedText(await findResult("回答できませんでした"))).toContain(
      "問題が更新されました。読み直してください。",
    );
    expect(await screen.findByText("新しい問題")).toBeTruthy();
    expect(screen.queryByText("桃の色は？")).toBeNull();
    // 版が変わったので、答えは空に戻す
    expect(within(question(1)).getByRole("radio", { name: "はい" })).toHaveProperty(
      "checked",
      false,
    );
  });
});

test("完了したクイズは、完了の文だけを出す", async () => {
  await openWith(quizTask({ myProgress: myProgress("completed") }));
  expect(screen.getByText("全問正解しました。お疲れさまでした。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "回答する" })).toBeNull();
});
