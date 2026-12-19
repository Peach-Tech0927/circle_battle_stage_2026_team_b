import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { describedText, findResult } from "../../test/result";
import { AuthProvider } from "../auth";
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
  // useNavigate などを使うので、ルーターの中に置く。「戻る」の行き先を確かめるため、運営画面とメンバー画面のホームも置く
  const router = createMemoryRouter(
    [
      { path: "/admin/tasks/new", element: <AdminTaskNewPage /> },
      { path: "/admin", element: <p>運営画面のホーム</p> },
      { path: "/", element: <p>メンバー画面のホーム</p> },
    ],
    { initialEntries: ["/admin/tasks/new"] },
  );
  render(<RouterProvider router={router} />);
}

/**
 * いまから days 日後の、datetime-local に入れる日本時間の値（例: 2026-12-31T18:00）。
 * 締め切りはいまより後でないと断られるので、決まった日付ではなく、いまからの相対で作る
 */
function jstInputDaysLater(days: number) {
  const time = Date.now() + days * 24 * 60 * 60 * 1000 + 9 * 60 * 60 * 1000;
  return new Date(time).toISOString().slice(0, 16);
}

/** 貢献タスクとして、締め切り以外の必須の項目を埋める */
async function fillContribution() {
  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "部室の掃除");
  await userEvent.type(screen.getByLabelText(/ポイント/), "100");
  await userEvent.type(screen.getByLabelText(/説明/), "机と床をきれいにする");
}

/** 送った本文（1 回目の呼び出し） */
function sentBody() {
  const [, init] = fetchMock.mock.calls[0]!;
  return JSON.parse(String(init?.body));
}

test("空のまま投稿すると、必須の項目にエラーが出て、API は呼ばない", async () => {
  renderPage();
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  expect(describedText(await findResult("タスクを作成できませんでした"))).toContain(
    "入力内容を確認してください",
  );
  expect(screen.getByText("＊タイトルを入力してください")).toBeTruthy();
  expect(screen.getByText("＊説明を入力してください")).toBeTruthy();
  expect(screen.getByText("＊種類は成長タスクか貢献タスクを選んでください")).toBeTruthy();
  expect(screen.getByText("＊ポイントを入力してください")).toBeTruthy();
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
  const closesAt = jstInputDaysLater(7);
  await userEvent.type(screen.getByLabelText("締め切り日時"), closesAt);
  // 入力が本当に入ったことを確かめる（入っていなければ、下の closesAt: null は何も確かめていない）
  expect(screen.getByLabelText("締め切り日時")).toHaveProperty("value", closesAt);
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
  fetchMock.mockResolvedValue(
    Response.json({ id: "task-1", title: "GitHub に README を書く" }, { status: 201 }),
  );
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
  const closesAt = jstInputDaysLater(7);
  await userEvent.type(screen.getByLabelText("締め切り日時"), closesAt);
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "GitHub に README を書く");
  await userEvent.type(screen.getByLabelText(/ポイント/), "10");
  await userEvent.type(screen.getByLabelText(/説明/), "自分のリポジトリに README を足す");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
  respond(Response.json({ id: "task-1", title: "GitHub に README を書く" }, { status: 201 }));

  expect(await screen.findByText("タスクを作成しました")).toBeTruthy();
  // 送った項目は空に戻り、書き換えた種類と、送っていない定員・締め切りは残る
  expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "");
  expect(screen.getByRole("radio", { name: "貢献タスク" })).toHaveProperty("checked", true);
  expect(screen.getByLabelText("定員")).toHaveProperty("value", "5");
  expect(screen.getByLabelText("締め切り日時")).toHaveProperty("value", closesAt);
});

describe("エラーの要約とフォーカス", () => {
  test("投稿に失敗すると、要約にフォーカスが移り、項目ごとのエラーへのリンクが画面の順に並ぶ", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));

    // 要約の囲みにフォーカスが移る（findResult が確かめる）
    const summary = await findResult("タスクを作成できませんでした");
    expect(
      within(summary)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual([
      "種類は成長タスクか貢献タスクを選んでください",
      "タイトルを入力してください",
      "ポイントを入力してください",
      "説明を入力してください",
    ]);
  });

  test("要約のリンクを押すと、その項目の入力欄へフォーカスが移る", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    const summary = await findResult("タスクを作成できませんでした");

    await userEvent.click(
      within(summary).getByRole("link", { name: "タイトルを入力してください" }),
    );
    expect(document.activeElement).toBe(screen.getByLabelText(/タイトル/));

    // 種類はラジオボタンのまとまりなので、最初の選択肢へ移る
    await userEvent.click(
      within(summary).getByRole("link", { name: "種類は成長タスクか貢献タスクを選んでください" }),
    );
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "成長タスク" }));
  });

  test("直した項目と、隠れた項目のリンクは要約から外す", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
    await userEvent.click(within(group(/定員/)!).getByRole("radio", { name: "あり" }));
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    const links = () =>
      within(screen.getByRole("group", { name: "タスクを作成できませんでした" }))
        .getAllByRole("link")
        .map((link) => link.textContent);
    expect(links()).toContain("定員を整数で入力してください");

    await userEvent.type(screen.getByLabelText(/タイトル/), "部");
    await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
    expect(links()).toEqual(["ポイントを入力してください", "説明を入力してください"]);
  });

  test("続けて 2 回失敗しても、そのたびに要約へフォーカスが移る", async () => {
    renderPage();
    const submitButton = screen.getByRole("button", { name: "投稿" });
    await userEvent.click(submitButton);
    const summary = await findResult("タスクを作成できませんでした");

    await userEvent.click(submitButton);
    expect(document.activeElement).not.toBe(submitButton);
    expect(document.activeElement).toBe(summary);
  });

  test("API が項目のエラーを返したときも、要約と項目の下に出す", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        {
          ok: false,
          error: "invalid_input",
          issues: [
            {
              code: "custom",
              path: ["closesAt"],
              message: "締め切りは現在より後の日時にしてください",
            },
          ],
        },
        { status: 400 },
      ),
    );
    renderPage();
    await fillContribution();
    await userEvent.click(within(group(/締め切り日時/)!).getByRole("radio", { name: "あり" }));
    await userEvent.type(screen.getByLabelText("締め切り日時"), jstInputDaysLater(1));
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));

    const summary = await findResult("タスクを作成できませんでした");
    expect(
      within(summary).getByRole("link", { name: "締め切りは現在より後の日時にしてください" }),
    ).toBeTruthy();
    expect(screen.getByText("＊締め切りは現在より後の日時にしてください")).toBeTruthy();
  });

  test("動きを減らす設定なら、先頭へのスクロールを一瞬で済ませる", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo");
    window.matchMedia = vi.fn((query: string) => ({ matches: true, media: query })) as never;
    try {
      renderPage();
      await userEvent.click(screen.getByRole("button", { name: "投稿" }));
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "auto" });
    } finally {
      // jsdom にはもともと matchMedia がない
      delete (window as { matchMedia?: unknown }).matchMedia;
    }
  });

  test("動きを減らす設定でなければ、なめらかにスクロールする", async () => {
    const scrollTo = vi.spyOn(window, "scrollTo");
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "smooth" });
  });
});

describe("ポイント・定員の欄", () => {
  test.each(["1e3", "1.5", "-1", "10ポイント"])(
    "ポイントに %s を入れると、整数で入れるよう伝え、API は呼ばない",
    async (value) => {
      renderPage();
      await userEvent.type(screen.getByLabelText(/ポイント/), value);
      await userEvent.click(screen.getByRole("button", { name: "投稿" }));
      expect(screen.getByText("＊ポイントは整数で入力してください")).toBeTruthy();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  test("全角数字は半角に直して送る", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPage();
    await fillContribution();
    await userEvent.clear(screen.getByLabelText(/ポイント/));
    await userEvent.type(screen.getByLabelText(/ポイント/), "１２０");
    await userEvent.click(within(group(/定員/)!).getByRole("radio", { name: "あり" }));
    await userEvent.type(screen.getByLabelText("定員"), "５");
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(sentBody()).toMatchObject({ rewardPoints: 120, capacity: 5 });
  });

  test("定員に 1e3 を入れると、整数で入れるよう伝える", async () => {
    renderPage();
    await fillContribution();
    await userEvent.click(within(group(/定員/)!).getByRole("radio", { name: "あり" }));
    await userEvent.type(screen.getByLabelText("定員"), "1e3");
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(screen.getByText("＊定員は整数で入力してください")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("ポイントと定員は文字の欄で、数字のキーボードを出す（ホイールで値が変わらない）", () => {
    renderPage();
    const points = screen.getByLabelText(/ポイント/);
    expect(points.getAttribute("type")).toBe("text");
    expect(points.getAttribute("inputmode")).toBe("numeric");
  });
});

describe("締め切り日時", () => {
  test("いまより前の締め切りは、投稿前に締め切りのエラーにし、API は呼ばない", async () => {
    renderPage();
    await fillContribution();
    await userEvent.click(within(group(/締め切り日時/)!).getByRole("radio", { name: "あり" }));
    await userEvent.type(screen.getByLabelText("締め切り日時"), jstInputDaysLater(-1));
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(screen.getByText("＊締め切りは現在より後の日時にしてください")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("いまより後の締め切りは、UTC に直して送る", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPage();
    await fillContribution();
    await userEvent.click(within(group(/締め切り日時/)!).getByRole("radio", { name: "あり" }));
    const closesAt = jstInputDaysLater(3);
    await userEvent.type(screen.getByLabelText("締め切り日時"), closesAt);
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(sentBody().closesAt).toBe(new Date(`${closesAt}+09:00`).toISOString());
  });

  test("欄の min は、日本時間の次の 1 分（端末のタイムゾーンによらない）", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2026-12-19 12:00:30 JST
    vi.setSystemTime(new Date("2026-12-19T03:00:30.000Z"));
    try {
      renderPage();
      await userEvent.click(within(group(/締め切り日時/)!).getByRole("radio", { name: "あり" }));
      expect(screen.getByLabelText("締め切り日時").getAttribute("min")).toBe("2026-12-19T12:01");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("成功したとき", () => {
  test("成功の表示にフォーカスが移り、作ったタスクへのリンクが出る", async () => {
    fetchMock.mockResolvedValue(
      Response.json({ id: "task-1", title: "部室の掃除" }, { status: 201 }),
    );
    renderPage();
    await fillContribution();
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));

    const result = await findResult("タスクを作成しました");
    expect(describedText(result)).toContain("「部室の掃除」を作成しました。");
    expect(
      within(result).getByRole("link", { name: "作成したタスクを見る" }).getAttribute("href"),
    ).toBe("/tasks/task-1");
  });
});

describe("残りの文字数", () => {
  test("タイトルと説明に残りの文字数を出し、前後の空白を除き NFC にしてから数える", async () => {
    renderPage();
    expect(screen.getByText("残り50文字")).toBeTruthy();
    expect(screen.getByText("残り3000文字")).toBeTruthy();

    await userEvent.click(screen.getByLabelText(/タイトル/));
    // e + 結合アクセントは、NFC で é の 1 文字になる
    await userEvent.paste("  Cafe\u0301 ");
    expect(screen.getByText("残り46文字")).toBeTruthy();
  });

  test("上限を超えると、超えた文字数を出す", async () => {
    renderPage();
    await userEvent.click(screen.getByLabelText(/タイトル/));
    await userEvent.paste("あ".repeat(52));
    expect(screen.getByText("2文字多すぎます")).toBeTruthy();
  });

  test("残りの文字数は、入力欄の説明として読み上げられる", () => {
    renderPage();
    const title = screen.getByLabelText(/タイトル/);
    const ids = title.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toContain("残り50文字");
  });
});

describe("戻る", () => {
  test("何も入力していなければ、確かめずに戻る。URL を直接開いていたら、運営画面のホームへ戻る", async () => {
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByText("運営画面のホーム")).toBeTruthy();
  });

  test("入力の途中なら確認を出し、問いかけの文に初期フォーカス。Esc で閉じて「戻る」へフォーカスを戻す", async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/タイトル/), "部室");
    await userEvent.click(screen.getByRole("button", { name: "戻る" }));

    // 確定のボタン（内容を消して移る）ではなく、問いかけの文へ。Enter を続けて押しただけで消えないように
    const confirm = screen.getByRole("group", { name: /ページを移ると消えます/ });
    expect(document.activeElement).toBe(within(confirm).getByText(/ページを移ると消えます/));

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("group", { name: /ページを移ると消えます/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "戻る" }));
    expect(screen.getByLabelText(/タイトル/)).toHaveProperty("value", "部室");
  });

  test("「入力を続ける」を押すと確認を閉じ、「戻る」へフォーカスを戻す", async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/タイトル/), "部室");
    await userEvent.click(screen.getByRole("button", { name: "戻る" }));
    await userEvent.click(screen.getByRole("button", { name: "入力を続ける" }));
    expect(screen.queryByRole("group", { name: /ページを移ると消えます/ })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "戻る" }));
  });

  test("「内容を消して移る」を押すと戻る", async () => {
    renderPage();
    await userEvent.type(screen.getByLabelText(/タイトル/), "部室");
    await userEvent.click(screen.getByRole("button", { name: "戻る" }));
    await userEvent.click(screen.getByRole("button", { name: "内容を消して移る" }));
    expect(screen.getByText("運営画面のホーム")).toBeTruthy();
  });
});

test("429（操作が多すぎる）なら、少し待つよう案内し、入力は残す", async () => {
  fetchMock.mockResolvedValue(Response.json({ ok: false, error: "rate_limited" }, { status: 429 }));
  renderPage();
  await fillContribution();
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  const result = await findResult("タスクを作成できませんでした");
  expect(describedText(result)).toBe("操作が多すぎます。少し待ってからもう一度お試しください。");
  expect((screen.getByLabelText(/タイトル/) as HTMLInputElement).value).not.toBe("");
});

test("ログインの期限が切れていたら（401）、ログインし直す案内を出してそこへフォーカスを移す", async () => {
  fetchMock.mockImplementation(async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (new URL(url, "http://localhost").pathname === "/api/auth/me") {
      return Response.json({
        user: {
          id: "admin-1",
          githubUsername: "admin",
          name: null,
          avatarUrl: null,
          isAdmin: true,
        },
      });
    }
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  });
  // ログインし直す案内は、ログイン状態を確かめ直すために AuthProvider を使う
  const element = (
    <AuthProvider>
      <AdminTaskNewPage />
    </AuthProvider>
  );
  render(<RouterProvider router={createMemoryRouter([{ path: "*", element }])} />);
  await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
  await userEvent.type(screen.getByLabelText(/タイトル/), "GitHub に README を書く");
  await userEvent.type(screen.getByLabelText(/ポイント/), "10");
  await userEvent.type(screen.getByLabelText(/説明/), "自分のリポジトリに README を足す");
  await userEvent.click(screen.getByRole("button", { name: "投稿" }));

  const result = await findResult("ログインの期限が切れました");
  // ログインし直すと、ログイン状態を確かめ直すあいだにこのページが外れて入力が消えるので、先に伝える
  expect(describedText(result)).toBe(
    "ログインし直してください。ログインし直すと、入力した内容は消えます。必要な内容は、先に控えてください。",
  );
  expect(within(result).getByRole("button", { name: "ログインし直す" })).toBeTruthy();
});

describe("提出のしかた（#75）", () => {
  test("成長タスクのときだけ、種類のすぐ下に出す。既定は「Discord で提出」で、選んだ方式の説明と「作成後は変えられません」を添える", async () => {
    renderPage();
    expect(group(/提出のしかた/)).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "貢献タスク" }));
    expect(group(/提出のしかた/)).toBeNull();

    await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
    const methods = group(/提出のしかた/)!;
    expect(within(methods).getByRole("radio", { name: "Discord で提出" })).toHaveProperty(
      "checked",
      true,
    );
    expect(methods.textContent).toContain("Discord で提出し");
    expect(methods.textContent).toContain("作成後は変えられません。");

    await userEvent.click(within(methods).getByRole("radio", { name: "サイトで提出" }));
    expect(methods.textContent).toContain("このサイトで、提出する内容");
    // 説明は、まとまりの補足として読み上げられる
    expect(describedText(methods)).toContain("作成後は変えられません。");

    // 欄の並び: 種類 → 提出のしかた → タイトル
    const order = [
      screen.getByRole("group", { name: /種類/ }),
      methods,
      screen.getByLabelText(/タイトル/),
    ];
    for (let i = 1; i < order.length; i++) {
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });

  test("成長タスクでサイトで提出を選ぶと site を送る", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPage();
    await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
    await userEvent.click(screen.getByRole("radio", { name: "サイトで提出" }));
    await userEvent.type(screen.getByLabelText(/タイトル/), "自己紹介を書く");
    await userEvent.type(screen.getByLabelText(/ポイント/), "20");
    await userEvent.type(screen.getByLabelText(/説明/), "自己紹介を書いて提出する");
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(sentBody()).toMatchObject({ type: "growth", submissionMethod: "site" });
  });

  test("サイトで提出を選んだあと貢献タスクに変えたら、discord を送る", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    renderPage();
    await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
    await userEvent.click(screen.getByRole("radio", { name: "サイトで提出" }));
    await fillContribution();
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(sentBody()).toMatchObject({ type: "contribution", submissionMethod: "discord" });
  });

  test("API が提出のしかたを断ったら、その欄にエラーを出す", async () => {
    fetchMock.mockResolvedValue(
      Response.json(
        {
          ok: false,
          error: "invalid_input",
          issues: [
            {
              code: "custom",
              path: ["submissionMethod"],
              message: "提出のしかたを選べるのは成長タスクだけです",
            },
          ],
        },
        { status: 400 },
      ),
    );
    renderPage();
    await userEvent.click(screen.getByRole("radio", { name: "成長タスク" }));
    await userEvent.click(screen.getByRole("radio", { name: "サイトで提出" }));
    await userEvent.type(screen.getByLabelText(/タイトル/), "自己紹介を書く");
    await userEvent.type(screen.getByLabelText(/ポイント/), "20");
    await userEvent.type(screen.getByLabelText(/説明/), "自己紹介を書いて提出する");
    await userEvent.click(screen.getByRole("button", { name: "投稿" }));
    expect(await screen.findByText("＊提出のしかたを選べるのは成長タスクだけです")).toBeTruthy();
    expect(
      within(group(/提出のしかた/)!)
        .getByRole("radio", { name: "Discord で提出" })
        .getAttribute("aria-invalid"),
    ).toBe("true");
  });
});
