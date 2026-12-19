import type { MemberTaskDetail, SubmissionImage } from "@app/shared";
import { cleanup, act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { type Handler, deferred, me, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { T1, T2, callsOf, mockApiInOrder, myProgress, taskDetail } from "../../test/tasks";

// タスク詳細（/tasks/:taskId）。状態ごとのボタンの出し分けと、操作の結果の表示を確かめる。
// fetch を差し替えて、本物の API には送らない。

const ok =
  (task: MemberTaskDetail, status = 200) =>
  () =>
    Response.json(task, { status });
const fail = (error: string, status: number) => () =>
  Response.json({ ok: false, error }, { status });

/** 詳細の GET の応答と、そのあとの API の応答を順に用意して開き、読み込みが終わるまで待つ */
async function openWith(task: MemberTaskDetail, more: Record<string, Handler[]> = {}) {
  const { [`GET /api/tasks/${T1}`]: gets = [], ...rest } = more;
  const fetchMock = mockApiInOrder({ [`GET /api/tasks/${T1}`]: [ok(task), ...gets], ...rest });
  renderApp(`/tasks/${T1}`);
  await screen.findByRole("heading", { level: 1, name: task.title });
  return fetchMock;
}

const button = (name: string) => screen.queryByRole("button", { name });

/** 「あなたの状態」の枠 */
const myCard = () =>
  screen.getByRole("heading", { level: 2, name: "あなたの状態" }).closest("section") as HTMLElement;

const inProgress = myProgress("in_progress");

describe("表示", () => {
  test("説明・募集の情報を出す", async () => {
    await openWith(
      taskDetail({
        description: "1 行目\n2 行目",
        capacity: 5,
        participantCount: 3,
        closesAt: "2026-12-31T09:00:00.000Z",
      }),
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("貢献タスク");
    expect(text).toContain("10pt");
    expect(text).toContain("募集中");
    expect(text).toContain("3 / 5 人");
    expect(text).toContain("2026年12月31日 18:00");
    // 作成者は出さない（誰が運営か分かってしまうため。#28 の 6 節）
    expect(screen.queryByText("作成者")).toBeNull();
    expect(screen.getByText(/1 行目/).textContent).toBe("1 行目\n2 行目");
    // メンバーには運営の参加者の画面へのリンクを出さない
    expect(screen.queryByRole("link", { name: /参加者の画面/ })).toBeNull();
  });

  test("運営には、参加者の画面へのリンクを出す", async () => {
    mockApiInOrder({
      "GET /api/auth/me": [() => Response.json({ user: { ...me, isAdmin: true } })],
      [`GET /api/tasks/${T1}`]: [ok(taskDetail())],
    });
    renderApp(`/tasks/${T1}`);
    const link = await screen.findByRole("link", { name: "参加者の画面を開く（運営）" });
    expect(link.getAttribute("href")).toBe(`/admin/tasks/${T1}/participants`);
  });

  test("見つからなければ、そのことを出す", async () => {
    mockApiInOrder({ [`GET /api/tasks/${T1}`]: [fail("not_found", 404)] });
    renderApp(`/tasks/${T1}`);
    expect(await screen.findByRole("heading", { name: "タスクが見つかりません" })).toBeTruthy();
  });

  test.each([
    ["パスを差し替える値", "..%2F..%2Fadmin%2Fsubmissions"],
    ["使えない文字（.）を含む値", "t1.json"],
  ])("URL の ID が %s なら、API を呼ばずに「見つかりません」を出す", async (_, taskId) => {
    const fetchMock = mockApiInOrder({});
    renderApp(`/tasks/${taskId}`);
    expect(await screen.findByRole("heading", { name: "タスクが見つかりません" })).toBeTruthy();
    expect(callsOf(fetchMock)).toEqual([]);
  });

  test("読み込みに失敗したら、エラーを出す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockApiInOrder({ [`GET /api/tasks/${T1}`]: [fail("internal_server_error", 500)] });
    renderApp(`/tasks/${T1}`);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "タスクを読み込めませんでした",
    );
    // 失敗の画面にも h1 を置く
    expect(screen.getByRole("heading", { level: 1, name: "タスク" })).toBeTruthy();
  });

  test("読み込み中にも h1 を置き、読み込みが済んで見出しがタスク名に変わっても、フォーカスは動かさない", async () => {
    const detail = deferred<Response>();
    mockApiInOrder({ [`GET /api/tasks/${T1}`]: [() => detail.promise] });
    // 別のページから詳細へ移る（移ったときは h1 にフォーカスが移る）
    const { navigate } = renderApp("/no-such-page");
    await screen.findByRole("heading", { level: 1, name: "ページが見つかりません" });
    await act(() => navigate(`/tasks/${T1}`));
    const heading = await screen.findByRole("heading", { level: 1, name: "タスク" });
    expect(screen.getByText("読み込み中…")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(heading));

    // 読み込み中に別の場所へフォーカスを移しておく。読み込みが済んでも、そこから動かさない
    const back = screen.getByRole("link", { name: "タスク一覧へ戻る" });
    back.focus();
    await act(async () => detail.resolve(Response.json(taskDetail())));
    expect(await screen.findByRole("heading", { level: 1, name: "部室の掃除" })).toBe(heading);
    expect(document.activeElement).toBe(back);
  });

  test("ログインの期限が切れていたら（401）、ログインし直す案内を出す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockApiInOrder({ [`GET /api/tasks/${T1}`]: [fail("unauthorized", 401)] });
    renderApp(`/tasks/${T1}`);
    expect((await screen.findByRole("alert")).textContent).toContain("ログインの期限が切れました");
  });
});

describe("状態ごとのボタン", () => {
  test("未参加で募集中なら「やります」だけ", async () => {
    await openWith(taskDetail());
    expect(button("やります")).not.toBeNull();
    expect(button("判定をお願いする")).toBeNull();
    expect(button("辞退する")).toBeNull();
  });

  test("成長タスクは「挑戦する」", async () => {
    await openWith(taskDetail({ type: "growth" }));
    expect(button("挑戦する")).not.toBeNull();
    expect(button("やります")).toBeNull();
  });

  test("満員なら参加のボタンは出さず、理由を言葉で出す", async () => {
    await openWith(
      taskDetail({
        capacity: 1,
        participantCount: 1,
        recruitmentStatus: "closed",
        closedReasons: ["capacity_reached"],
      }),
    );
    expect(button("やります")).toBeNull();
    expect(screen.getByText(/満員のため、いまは参加できません/)).toBeTruthy();
  });

  test("募集終了なら参加のボタンは出さない", async () => {
    await openWith(taskDetail({ recruitmentStatus: "closed", closedReasons: ["deadline_passed"] }));
    expect(button("やります")).toBeNull();
    expect(screen.getByText("募集が終了したため、参加できません。")).toBeTruthy();
  });

  test("参加中なら「判定をお願いする」と「辞退する」", async () => {
    await openWith(taskDetail({ myProgress: inProgress }));
    expect(button("判定をお願いする")).not.toBeNull();
    expect(button("辞退する")).not.toBeNull();
    expect(button("やります")).toBeNull();
    expect(button("判定の依頼を取り下げる")).toBeNull();
  });

  test("募集が終わっていても、参加中なら判定依頼・辞退のボタンを出す", async () => {
    await openWith(
      taskDetail({
        recruitmentStatus: "closed",
        closedReasons: ["manual"],
        myProgress: inProgress,
      }),
    );
    expect(button("判定をお願いする")).not.toBeNull();
    expect(button("辞退する")).not.toBeNull();
  });

  test("承認待ちなら「判定の依頼を取り下げる」と「辞退する」", async () => {
    await openWith(taskDetail({ myProgress: myProgress("submitted") }));
    expect(button("判定の依頼を取り下げる")).not.toBeNull();
    expect(button("辞退する")).not.toBeNull();
    expect(button("判定をお願いする")).toBeNull();
    // 判定の依頼は済んでいるので、「判定をお願いする」を押すよう促す文は出さず、待っていることだけを伝える
    expect(within(myCard()).getByText("運営の確認を待っています。")).toBeTruthy();
    expect(within(myCard()).queryByText(/判定をお願いする/)).toBeNull();
  });

  test("参加中なら、成果を提出して「判定をお願いする」を押すよう促す", async () => {
    await openWith(taskDetail({ myProgress: inProgress }));
    expect(within(myCard()).getByText(/提出したら「判定をお願いする」を押すと/)).toBeTruthy();
  });

  test("完了なら操作のボタンは出さない", async () => {
    await openWith(taskDetail({ myProgress: myProgress("completed") }));
    expect(within(myCard()).queryAllByRole("button")).toHaveLength(0);
    expect(screen.getByText("運営に承認されました。お疲れさまでした。")).toBeTruthy();
  });
});

describe("操作", () => {
  const joined = taskDetail({ participantCount: 1, myProgress: inProgress });
  const progressOk =
    (status: "in_progress" | "submitted", code = 200) =>
    () =>
      Response.json(myProgress(status), { status: code });

  test("「やります」を押すと参加し、詳細を読み直して表示を変える", async () => {
    const fetchMock = await openWith(taskDetail({ capacity: 5 }), {
      [`POST /api/tasks/${T1}/participation`]: [progressOk("in_progress", 201)],
      [`GET /api/tasks/${T1}`]: [ok({ ...joined, capacity: 5 })],
    });

    await userEvent.click(screen.getByRole("button", { name: "やります" }));

    expect(await screen.findByText("参加しました")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "判定をお願いする" })).toBeTruthy();
    // 押した「やります」は消えるので、フォーカスは body に落とさず結果の表示へ移す（findResult が確かめる）
    const result = await findResult("参加しました");
    expect(describedText(result)).toBe(
      "取り組んだ成果を Discord で提出したら、「判定をお願いする」を押してください。",
    );
    expect(callsOf(fetchMock)).toEqual([
      `GET /api/tasks/${T1}`,
      `POST /api/tasks/${T1}/participation`,
      `GET /api/tasks/${T1}`,
    ]);
    // 参加人数も読み直した値になる
    expect(document.body.textContent).toContain("1 / 5 人");
    expect(myCard().textContent).toContain("参加中");
  });

  test("操作は URL の値ではなく、読み込んだタスクの ID に送る", async () => {
    // URL は大文字の ID。API は同じタスクを小文字の ID で返す
    const upper = T1.toUpperCase();
    const fetchMock = mockApiInOrder({
      // 2 回目は、参加したあとの読み直し
      [`GET /api/tasks/${upper}`]: [ok(taskDetail()), ok(joined)],
      [`POST /api/tasks/${T1}/participation`]: [progressOk("in_progress", 201)],
    });
    renderApp(`/tasks/${upper}`);
    await userEvent.click(await screen.findByRole("button", { name: "やります" }));
    expect(await screen.findByText("参加しました")).toBeTruthy();
    expect(callsOf(fetchMock)).toContain(`POST /api/tasks/${T1}/participation`);
  });

  test("成長タスクは「挑戦する」で参加し、「挑戦を始めました」と出す", async () => {
    const growth = taskDetail({ type: "growth" });
    await openWith(growth, {
      [`POST /api/tasks/${T1}/participation`]: [progressOk("in_progress", 201)],
      [`GET /api/tasks/${T1}`]: [ok({ ...growth, participantCount: 1, myProgress: inProgress })],
    });
    await userEvent.click(screen.getByRole("button", { name: "挑戦する" }));
    expect(await screen.findByText("挑戦を始めました")).toBeTruthy();
  });

  test("「判定をお願いする」は判定依頼の API に送る", async () => {
    const fetchMock = await openWith(joined, {
      [`POST /api/tasks/${T1}/participation/submission`]: [progressOk("submitted")],
      [`GET /api/tasks/${T1}`]: [ok({ ...joined, myProgress: myProgress("submitted") })],
    });
    await userEvent.click(screen.getByRole("button", { name: "判定をお願いする" }));
    expect(await screen.findByRole("button", { name: "判定の依頼を取り下げる" })).toBeTruthy();
    expect(callsOf(fetchMock)).toContain(`POST /api/tasks/${T1}/participation/submission`);
  });

  test("「判定の依頼を取り下げる」は判定依頼の API に DELETE で送る", async () => {
    const submitted = taskDetail({ participantCount: 1, myProgress: myProgress("submitted") });
    const fetchMock = await openWith(submitted, {
      [`DELETE /api/tasks/${T1}/participation/submission`]: [progressOk("in_progress")],
      [`GET /api/tasks/${T1}`]: [ok(joined)],
    });
    await userEvent.click(screen.getByRole("button", { name: "判定の依頼を取り下げる" }));
    expect(await screen.findByText("判定の依頼を取り下げました")).toBeTruthy();
    expect(callsOf(fetchMock)).toContain(`DELETE /api/tasks/${T1}/participation/submission`);
  });

  test("辞退は確認を挟み、「やめる」なら送らない。開いたら問いかけに、やめたら「辞退する」にフォーカスを移す", async () => {
    const fetchMock = await openWith(joined);
    const question = "このタスクを辞退しますか？";

    const leave = screen.getByRole("button", { name: "辞退する" });
    await userEvent.click(leave);
    // 問いかけを名前にしたまとまり。フォーカスは確定のボタンではなく問いかけの文へ
    const group = screen.getByRole("group", { name: question });
    expect(document.activeElement).toBe(within(group).getByText(question));
    expect(group.closest("[role=status]")).toBeNull();
    // 確認のあいだも「辞退する」は残し、押せない状態にする
    expect(leave.getAttribute("aria-disabled")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "やめる" }));
    expect(screen.queryByText(question)).toBeNull();
    expect(document.activeElement).toBe(leave);
    expect(leave.getAttribute("aria-disabled")).toBe("false");

    // Esc でもやめられ、「辞退する」へフォーカスが戻る
    await userEvent.click(leave);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByText(question)).toBeNull();
    expect(document.activeElement).toBe(leave);
    expect(callsOf(fetchMock)).toEqual([`GET /api/tasks/${T1}`]);
  });

  test("辞退を確定すると参加の API に DELETE で送り、未参加の表示に戻る", async () => {
    const fetchMock = await openWith(joined, {
      [`DELETE /api/tasks/${T1}/participation`]: [
        () => Response.json({ ...myProgress(), status: "released", releasedReason: "member" }),
      ],
      [`GET /api/tasks/${T1}`]: [ok(taskDetail())],
    });

    await userEvent.click(screen.getByRole("button", { name: "辞退する" }));
    await userEvent.click(screen.getByRole("button", { name: "辞退を確定する" }));

    expect(await screen.findByText("辞退しました")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "やります" })).toBeTruthy();
    // 確認も「辞退する」も消えるので、フォーカスは結果の表示へ移す
    await findResult("辞退しました");
    expect(callsOf(fetchMock)).toEqual([
      `GET /api/tasks/${T1}`,
      `DELETE /api/tasks/${T1}/participation`,
      `GET /api/tasks/${T1}`,
    ]);
  });

  test("辞退を確定したら、応答が返るまで確認を開いたまま「送信中…」を出し、やめられない。返ったら閉じて結果へフォーカスを移す", async () => {
    const pendingLeave = deferred<Response>();
    await openWith(joined, {
      [`DELETE /api/tasks/${T1}/participation`]: [() => pendingLeave.promise],
      [`GET /api/tasks/${T1}`]: [ok(taskDetail())],
    });
    const question = "このタスクを辞退しますか？";

    await userEvent.click(screen.getByRole("button", { name: "辞退する" }));
    await userEvent.click(screen.getByRole("button", { name: "辞退を確定する" }));

    const group = screen.getByRole("group", { name: question });
    const sending = within(group).getByRole("button", { name: "送信中…" });
    expect(sending.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(group).getByRole("button", { name: "やめる" }).getAttribute("aria-disabled"),
    ).toBe("true");
    // 送ったあとは、やめる・Esc を受け付けない
    await userEvent.click(within(group).getByRole("button", { name: "やめる" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("group", { name: question })).toBeTruthy();

    pendingLeave.resolve(
      Response.json({ ...myProgress(), status: "released", releasedReason: "member" }),
    );
    expect(await screen.findByText("辞退しました")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("group", { name: question })).toBeNull());
    await findResult("辞退しました");
  });

  test("辞退の確認を開いているあいだは、「判定をお願いする」を押せず、送らない", async () => {
    const fetchMock = await openWith(joined);
    await userEvent.click(screen.getByRole("button", { name: "辞退する" }));

    const submit = screen.getByRole("button", { name: "判定をお願いする" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(submit);
    expect(callsOf(fetchMock)).toEqual([`GET /api/tasks/${T1}`]);
    expect(screen.getByRole("group", { name: "このタスクを辞退しますか？" })).toBeTruthy();
  });

  test("辞退の確認を開いているあいだは、「判定の依頼を取り下げる」も押せない", async () => {
    const submitted = taskDetail({ participantCount: 1, myProgress: myProgress("submitted") });
    const fetchMock = await openWith(submitted);
    await userEvent.click(screen.getByRole("button", { name: "辞退する" }));

    const withdraw = screen.getByRole("button", { name: "判定の依頼を取り下げる" });
    expect(withdraw.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(withdraw);
    expect(callsOf(fetchMock)).toEqual([`GET /api/tasks/${T1}`]);
  });

  test("409 not_recruiting なら理由を出し、最新の状態を読み直す", async () => {
    const full = taskDetail({
      capacity: 1,
      participantCount: 1,
      recruitmentStatus: "closed",
      closedReasons: ["capacity_reached"],
    });
    const fetchMock = await openWith(taskDetail(), {
      [`POST /api/tasks/${T1}/participation`]: [
        () =>
          Response.json(
            { ok: false, error: "not_recruiting", closedReasons: ["capacity_reached"] },
            { status: 409 },
          ),
      ],
      [`GET /api/tasks/${T1}`]: [ok(full)],
    });

    await userEvent.click(screen.getByRole("button", { name: "やります" }));

    const result = await findResult("参加できませんでした");
    expect(describedText(result)).toBe("定員に達しました。最新の状態を表示しています。");
    // 読み直した結果、参加のボタンが消える
    expect(await screen.findByText(/満員のため、いまは参加できません/)).toBeTruthy();
    expect(callsOf(fetchMock)).toEqual([
      `GET /api/tasks/${T1}`,
      `POST /api/tasks/${T1}/participation`,
      `GET /api/tasks/${T1}`,
    ]);
  });

  test("409 invalid_transition なら、いまの状態を添えて出す", async () => {
    await openWith(joined, {
      [`POST /api/tasks/${T1}/participation/submission`]: [
        () =>
          Response.json(
            { ok: false, error: "invalid_transition", status: "completed" },
            { status: 409 },
          ),
      ],
      [`GET /api/tasks/${T1}`]: [ok({ ...joined, myProgress: myProgress("completed") })],
    });
    await userEvent.click(screen.getByRole("button", { name: "判定をお願いする" }));
    expect(describedText(await findResult("判定をお願いできませんでした"))).toContain(
      "いまの状態（完了）では、この操作はできません。",
    );
    expect(await screen.findByText("運営に承認されました。お疲れさまでした。")).toBeTruthy();
  });

  test("操作が 404 なら読み直し、タスクが見つからないと出す", async () => {
    await openWith(joined, {
      [`POST /api/tasks/${T1}/participation/submission`]: [fail("not_found", 404)],
      [`GET /api/tasks/${T1}`]: [fail("not_found", 404)],
    });
    await userEvent.click(screen.getByRole("button", { name: "判定をお願いする" }));
    expect(await screen.findByRole("heading", { name: "タスクが見つかりません" })).toBeTruthy();
  });

  test("操作が 401 なら、ログインし直す案内を出す", async () => {
    await openWith(joined, {
      [`POST /api/tasks/${T1}/participation/submission`]: [fail("unauthorized", 401)],
    });
    await userEvent.click(screen.getByRole("button", { name: "判定をお願いする" }));
    const result = await findResult("ログインの期限が切れました");
    expect(within(result).getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  });

  test("操作が 429（操作が多すぎる）なら、少し待つよう案内し、詳細は読み直さない", async () => {
    const fetchMock = await openWith(joined, {
      [`POST /api/tasks/${T1}/participation/submission`]: [fail("rate_limited", 429)],
    });
    await userEvent.click(screen.getByRole("button", { name: "判定をお願いする" }));
    const result = await findResult("判定をお願いできませんでした");
    expect(describedText(result)).toBe("操作が多すぎます。少し待ってからもう一度お試しください。");
    expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith(`/api/tasks/${T1}`)),
    ).toHaveLength(1);
  });

  test("通信に失敗したら、決まった文でエラーを出す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openWith(joined, {
      [`POST /api/tasks/${T1}/participation/submission`]: [
        () => Promise.reject(new TypeError("Failed to fetch")),
      ],
    });

    await userEvent.click(screen.getByRole("button", { name: "判定をお願いする" }));

    const result = await findResult("判定をお願いできませんでした");
    expect(describedText(result)).toBe("処理に失敗しました。もう一度お試しください。");
  });

  test("操作のあとの読み直しが終わるまでは、次の操作を送らない", async () => {
    // 読み直しの GET は、テストが返すまで止めておく
    const pendingGet = deferred<Response>();
    const fetchMock = await openWith(taskDetail(), {
      [`POST /api/tasks/${T1}/participation`]: [progressOk("in_progress", 201)],
      [`GET /api/tasks/${T1}`]: [() => pendingGet.promise],
    });

    await userEvent.click(screen.getByRole("button", { name: "やります" }));
    expect(await screen.findByText("参加しました")).toBeTruthy();
    // 表示はまだ古い（未参加）が、押しても送らない
    await userEvent.click(screen.getByRole("button", { name: "送信中…" }));
    expect(callsOf(fetchMock)).toEqual([
      `GET /api/tasks/${T1}`,
      `POST /api/tasks/${T1}/participation`,
      `GET /api/tasks/${T1}`,
    ]);

    pendingGet.resolve(Response.json(joined));
    expect(await screen.findByRole("button", { name: "判定をお願いする" })).toBeTruthy();
  });

  test("応答を待つあいだにボタンを 2 回押しても、送るのは 1 回だけ", async () => {
    const pendingPost = deferred<Response>();
    const fetchMock = await openWith(taskDetail(), {
      [`POST /api/tasks/${T1}/participation`]: [() => pendingPost.promise],
      [`GET /api/tasks/${T1}`]: [ok(joined)],
    });

    await userEvent.dblClick(screen.getByRole("button", { name: "やります" }));
    await userEvent.click(screen.getByRole("button", { name: "送信中…" }));
    pendingPost.resolve(Response.json(myProgress(), { status: 201 }));

    expect(await screen.findByText("参加しました")).toBeTruthy();
    expect(callsOf(fetchMock).filter((call) => call.startsWith("POST"))).toEqual([
      `POST /api/tasks/${T1}/participation`,
    ]);
  });
});

describe("別のタスクへの移動", () => {
  const taskB = taskDetail({ id: T2, title: "紹介文を書く" });

  test("同じ詳細の画面で A → B に移ると、B の読み込み中は A の内容とボタンが出ない", async () => {
    const pendingB = deferred<Response>();
    mockApiInOrder({
      [`GET /api/tasks/${T1}`]: [ok(taskDetail())],
      [`GET /api/tasks/${T2}`]: [() => pendingB.promise],
    });
    const { navigate } = renderApp(`/tasks/${T1}`);
    await screen.findByRole("heading", { level: 1, name: "部室の掃除" });

    act(() => {
      void navigate(`/tasks/${T2}`);
    });

    expect(await screen.findByText("読み込み中…")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1, name: "部室の掃除" })).toBeNull();
    expect(button("やります")).toBeNull();

    pendingB.resolve(Response.json(taskB));
    expect(await screen.findByRole("heading", { level: 1, name: "紹介文を書く" })).toBeTruthy();
  });

  test("移動後に A の操作の応答が届いても、B の表示は変わらず、A の成功メッセージも出ない", async () => {
    const pendingSubmit = deferred<Response>();
    const fetchMock = mockApiInOrder({
      [`GET /api/tasks/${T1}`]: [ok(taskDetail({ participantCount: 1, myProgress: inProgress }))],
      [`POST /api/tasks/${T1}/participation/submission`]: [() => pendingSubmit.promise],
      [`GET /api/tasks/${T2}`]: [ok(taskB)],
    });
    const { navigate } = renderApp(`/tasks/${T1}`);
    await userEvent.click(await screen.findByRole("button", { name: "判定をお願いする" }));

    act(() => {
      void navigate(`/tasks/${T2}`);
    });
    await screen.findByRole("heading", { level: 1, name: "紹介文を書く" });

    // A の判定依頼の応答が、移動のあとに届く
    pendingSubmit.resolve(Response.json(myProgress("submitted")));
    await pendingSubmit.promise;
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByRole("heading", { level: 1, name: "紹介文を書く" })).toBeTruthy();
    expect(screen.queryByText("判定をお願いしました")).toBeNull();
    expect(button("やります")).not.toBeNull();
    // A の詳細を読み直しにいかない
    expect(callsOf(fetchMock)).toEqual([
      `GET /api/tasks/${T1}`,
      `POST /api/tasks/${T1}/participation/submission`,
      `GET /api/tasks/${T2}`,
    ]);
  });
});

describe("運営に取り消された参加の知らせ（#65）", () => {
  // 日本時間では 12月19日 00:05
  const release = {
    releasedAt: "2026-12-18T15:05:00.000Z",
    note: "提出物が\n見つかりませんでした",
  };

  test("見出し・取り消された日・運営からのコメント（改行を保つ）・続け方を出す。live region にはしない", async () => {
    await openWith(taskDetail({ adminRelease: release }));
    const card = myCard();
    const title = within(card).getByText("運営がこの参加を取り消しました");
    expect(title).toBeTruthy();
    expect(within(card).getByText(/取り消された日/).textContent).toBe("取り消された日: 12月19日");
    expect(within(card).getByText("運営からのコメント")).toBeTruthy();
    expect(within(card).getByText(/提出物が/).textContent).toBe("提出物が\n見つかりませんでした");
    expect(within(card).getByText("続けるには、もう一度参加してください。")).toBeTruthy();
    expect(within(card).queryByText("理由は運営に確認してください。")).toBeNull();
    // 開いたときに出ているものなので、読み上げの通知にはしない
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    // 参加し直せる
    expect(button("やります")).not.toBeNull();
  });

  test("理由がなければ、運営に確認するよう案内する", async () => {
    await openWith(taskDetail({ adminRelease: { ...release, note: null } }));
    const card = myCard();
    expect(within(card).getByText("理由は運営に確認してください。")).toBeTruthy();
    expect(within(card).queryByText("運営からのコメント")).toBeNull();
  });

  test("参加し直せない（募集終了・満員）なら、続け方は出さない", async () => {
    await openWith(
      taskDetail({
        adminRelease: release,
        recruitmentStatus: "closed",
        closedReasons: ["capacity_reached"],
      }),
    );
    expect(screen.getByText("運営がこの参加を取り消しました")).toBeTruthy();
    expect(screen.queryByText("続けるには、もう一度参加してください。")).toBeNull();
  });

  test("知らせがなければ出さない", async () => {
    await openWith(taskDetail());
    expect(screen.queryByText("運営がこの参加を取り消しました")).toBeNull();
  });

  test("参加中なら、知らせが届いていても出さない", async () => {
    await openWith(taskDetail({ myProgress: inProgress, adminRelease: release }));
    expect(screen.queryByText("運営がこの参加を取り消しました")).toBeNull();
  });
});

describe("サイトで提出するタスク（#75）", () => {
  const siteTask = (overrides: Partial<MemberTaskDetail> = {}) =>
    taskDetail({ type: "growth", submissionMethod: "site", ...overrides });
  const saved = (body: string, revision = 1, images: SubmissionImage[] = []) => ({
    body,
    images,
    revision,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
  });
  const field = () => screen.getByRole("textbox", { name: /提出する内容/ });
  /**
   * 送った本文。送った順に。サイトで提出するタスクは画像も送るため multipart（FormData）で送るので、
   * 欄ごとの値にまとめ直す（images はファイルの名前、keepImageIds は ID の配列）
   */
  const bodiesOf = (fetchMock: ReturnType<typeof mockApiInOrder>, method: string) =>
    fetchMock.mock.calls
      .filter(
        ([input, init]) =>
          String(input).endsWith("/participation/submission") && init?.method === method,
      )
      .map(([, init]) => {
        const data = init?.body;
        if (!(data instanceof FormData)) return JSON.parse(String(data));
        const value: Record<string, unknown> = {};
        for (const [key, field] of data.entries()) {
          if (key === "images" || key === "keepImageIds") {
            const list = (value[key] ?? []) as unknown[];
            list.push(typeof field === "string" ? field : field.name);
            value[key] = list;
          } else {
            value[key] = field;
          }
        }
        return value;
      });

  test("タスクの情報に「提出のしかた」を出す（成長タスクだけ）", async () => {
    await openWith(siteTask());
    expect(document.body.textContent).toContain("提出のしかたサイトで提出");
  });

  test("Discord で提出する成長タスクは「Discord で提出」と出し、入力欄は出さない", async () => {
    await openWith(taskDetail({ type: "growth", myProgress: inProgress }));
    expect(document.body.textContent).toContain("提出のしかたDiscord で提出");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("貢献タスクには「提出のしかた」を出さない", async () => {
    await openWith(taskDetail());
    expect(document.body.textContent).not.toContain("提出のしかた");
  });

  test("参加中: 入力欄・使える書式・残りの文字数を出し、残っている内容を初期値にする", async () => {
    await openWith(siteTask({ myProgress: inProgress, submission: saved("前に書いた内容") }));
    expect(field()).toHaveProperty("value", "前に書いた内容");
    const described = describedText(field());
    expect(described).toContain("使える書式");
    expect(described).toContain(`残り${3000 - "前に書いた内容".length}文字`);
    expect(button("判定をお願いする")).not.toBeNull();
    expect(button("辞退する")).not.toBeNull();
  });

  test("空のまま「判定をお願いする」を押すと、送らずに入力欄にエラーを付けてフォーカスを移す。直し始めたら消す", async () => {
    const fetchMock = await openWith(siteTask({ myProgress: inProgress }));
    await userEvent.click(button("判定をお願いする")!);
    expect(screen.getByText("＊提出する内容を入力してください")).toBeTruthy();
    expect(field().getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(field());
    expect(callsOf(fetchMock)).toEqual([`GET /api/tasks/${T1}`]);
    await userEvent.type(field(), "a");
    expect(screen.queryByText("＊提出する内容を入力してください")).toBeNull();
  });

  test("書いて「判定をお願いする」を押すと、整えた内容を送って読み直す", async () => {
    const fetchMock = await openWith(siteTask({ myProgress: inProgress }), {
      [`POST /api/tasks/${T1}/participation/submission`]: [
        () => Response.json(myProgress("submitted")),
      ],
      [`GET /api/tasks/${T1}`]: [
        ok(siteTask({ myProgress: myProgress("submitted"), submission: saved("# 成果") })),
      ],
    });
    await userEvent.type(field(), "  # 成果  ");
    await userEvent.click(button("判定をお願いする")!);
    await findResult("判定をお願いしました");
    expect(bodiesOf(fetchMock, "POST")).toEqual([{ body: "# 成果" }]);
    expect(await screen.findByRole("heading", { level: 3, name: "成果" })).toBeTruthy();
  });

  test("承認待ち: 提出した内容を Markdown で出し、「内容を直す」「判定の依頼を取り下げる」「辞退する」を出す", async () => {
    await openWith(
      siteTask({ myProgress: myProgress("submitted"), submission: saved("- **やった**") }),
    );
    const card = myCard();
    expect(card.textContent).toContain("運営の確認を待っています。");
    expect(within(card).getByRole("heading", { level: 3, name: "提出した内容" })).toBeTruthy();
    expect((await within(card).findByText("やった")).tagName).toBe("STRONG");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(button("内容を直す")).not.toBeNull();
    expect(button("判定の依頼を取り下げる")).not.toBeNull();
    expect(button("辞退する")).not.toBeNull();
  });

  test("「内容を直す」で入力欄に今の内容を出してフォーカスを移し、「やめる」で戻ると「内容を直す」にフォーカスを戻す", async () => {
    await openWith(siteTask({ myProgress: myProgress("submitted"), submission: saved("最初") }));
    await userEvent.click(button("内容を直す")!);
    expect(field()).toHaveProperty("value", "最初");
    expect(document.activeElement).toBe(field());
    expect(button("直した内容を保存する")).not.toBeNull();
    expect(button("判定の依頼を取り下げる")).toBeNull();
    expect(button("辞退する")).toBeNull();

    await userEvent.type(field(), "（書きかけ）");
    await userEvent.click(button("やめる")!);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(button("内容を直す"));
    // やめたら書きかけは捨て、もう一度開くと今の内容から始める
    await userEvent.click(button("内容を直す")!);
    expect(field()).toHaveProperty("value", "最初");
  });

  test("直した内容を保存すると PUT で送り、結果を出して読み直す", async () => {
    const fetchMock = await openWith(
      siteTask({ myProgress: myProgress("submitted"), submission: saved("最初") }),
      {
        [`PUT /api/tasks/${T1}/participation/submission`]: [
          () => Response.json(saved("直した", 2)),
        ],
        [`GET /api/tasks/${T1}`]: [
          ok(siteTask({ myProgress: myProgress("submitted"), submission: saved("直した", 2) })),
        ],
      },
    );
    await userEvent.click(button("内容を直す")!);
    await userEvent.clear(field());
    await userEvent.type(field(), "直した");
    await userEvent.click(button("直した内容を保存する")!);
    await findResult("提出した内容を直しました");
    expect(bodiesOf(fetchMock, "PUT")).toEqual([{ body: "直した", revision: "1" }]);
    expect(await within(myCard()).findByText("直した")).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("直している途中に運営が承認していたら（409）、理由を出して最新の状態を出す", async () => {
    await openWith(siteTask({ myProgress: myProgress("submitted"), submission: saved("最初") }), {
      [`PUT /api/tasks/${T1}/participation/submission`]: [fail("invalid_transition", 409)],
      [`GET /api/tasks/${T1}`]: [
        ok(siteTask({ myProgress: myProgress("completed"), submission: saved("最初") })),
      ],
    });
    await userEvent.click(button("内容を直す")!);
    await userEvent.type(field(), "追記");
    await userEvent.click(button("直した内容を保存する")!);
    await findResult("提出した内容を直せませんでした");
    expect(
      await within(myCard()).findByText("運営に承認されました。お疲れさまでした。"),
    ).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  test("完了: 承認されたことと、提出した内容を出す", async () => {
    await openWith(siteTask({ myProgress: myProgress("completed"), submission: saved("成果") }));
    const card = myCard();
    expect(card.textContent).toContain("運営に承認されました。お疲れさまでした。");
    expect(await within(card).findByText("成果")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /内容を直す|辞退する/ })).toBeNull();
  });

  test("辞退の確認に「提出した内容は消えます」を添える（提出物があるとき）", async () => {
    await openWith(siteTask({ myProgress: myProgress("submitted"), submission: saved("成果") }));
    await userEvent.click(button("辞退する")!);
    expect(screen.getByRole("group", { name: "このタスクを辞退しますか？" }).textContent).toContain(
      "提出した内容は消えます。",
    );
  });

  test("提出物がない参加中の辞退の確認には、消える旨を出さない", async () => {
    await openWith(siteTask({ myProgress: inProgress }));
    await userEvent.click(button("辞退する")!);
    expect(
      screen.getByRole("group", { name: "このタスクを辞退しますか？" }).textContent,
    ).not.toContain("提出した内容は消えます。");
  });

  test("参加したら、サイトで書いて出すことを案内する", async () => {
    await openWith(siteTask(), {
      [`POST /api/tasks/${T1}/participation`]: [() => Response.json(inProgress, { status: 201 })],
      [`GET /api/tasks/${T1}`]: [ok(siteTask({ myProgress: inProgress }))],
    });
    await userEvent.click(button("挑戦する")!);
    const result = await findResult("挑戦を始めました");
    expect(describedText(result)).toBe(
      "取り組んだ成果を書いたら、「判定をお願いする」を押してください。",
    );
  });

  describe("画像の添付（#75 の PR 2）", () => {
    const image = (id: string, contentType: SubmissionImage["contentType"] = "image/png") => ({
      id,
      contentType,
      byteSize: 2048,
    });
    const picker = () => screen.getByLabelText(/画像を選ぶ/) as HTMLInputElement;
    const pngFile = (name: string, size = 10) =>
      new File([new Uint8Array(size)], name, { type: "image/png" });
    const chosen = () => screen.queryByRole("list", { name: "添付する画像" });
    /** 読み上げ用の status の文 */
    const announced = () =>
      screen
        .getAllByRole("status")
        .map((el) => el.textContent)
        .join(" ");

    test("参加中: 「画像を選ぶ」に種類・枚数・大きさと、位置情報が残ることの説明を付ける", async () => {
      await openWith(siteTask({ myProgress: inProgress }));
      expect(picker().getAttribute("type")).toBe("file");
      expect(picker().getAttribute("accept")).toBe("image/jpeg,image/png,image/webp");
      expect(picker().multiple).toBe(true);
      const described = describedText(picker());
      expect(described).toContain("JPEG・PNG・WebP の画像を3枚まで（1枚5MBまで）");
      expect(described).toContain("画像に埋め込まれた位置情報などはそのまま残ります。");
    });

    test("選んだ画像を一覧に出して取り消せ、判定の依頼で本文と一緒に送る", async () => {
      const fetchMock = await openWith(siteTask({ myProgress: inProgress }), {
        [`POST /api/tasks/${T1}/participation/submission`]: [
          () => Response.json(myProgress("submitted")),
        ],
        [`GET /api/tasks/${T1}`]: [
          ok(
            siteTask({
              myProgress: myProgress("submitted"),
              submission: saved("成果", 1, [image("img-1")]),
            }),
          ),
        ],
      });
      await userEvent.upload(picker(), [pngFile("a.png"), pngFile("b.png"), pngFile("c.png")]);
      const list = chosen()!;
      // フォーカスは欄に残るので、足したことは常に置いてある status の文で伝える
      expect(announced()).toContain("画像を3枚追加しました。");
      expect(list.textContent).toContain("a.png");
      expect(list.textContent).toContain("c.png");
      await userEvent.click(within(list).getByRole("button", { name: "取り消す（b.png）" }));
      expect(chosen()!.textContent).not.toContain("b.png");
      expect(announced()).toContain("b.pngを取り消しました。");
      // 押したボタンが消えるので、画像を選ぶ欄へフォーカスを移す
      expect(document.activeElement).toBe(picker());

      await userEvent.type(field(), "成果");
      await userEvent.click(button("判定をお願いする")!);
      await findResult("判定をお願いしました");
      expect(bodiesOf(fetchMock, "POST")).toEqual([{ body: "成果", images: ["a.png", "c.png"] }]);
      // 読み直すと、提出した内容の下に画像を並べる
      const shown = await screen.findByRole("list", { name: "提出した画像" });
      const img = within(shown).getByRole("img", { name: "提出した画像 1枚目（全1枚）" });
      expect(img.getAttribute("src")).toBe("/api/submission-images/img-1");
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.closest("a")?.getAttribute("target")).toBe("_blank");
    });

    test("JPEG・PNG・WebP でないもの、5MB を超えるもの、4 枚目は一覧に足さず、欄にエラーを付ける", async () => {
      await openWith(siteTask({ myProgress: inProgress }));
      const gif = new File([new Uint8Array(10)], "anim.gif", { type: "image/gif" });
      const big = pngFile("big.png", 5 * 1024 * 1024 + 1);
      // accept に合わないファイルも選べたものとして渡す（ブラウザの選び方によっては選べるため）
      await userEvent.upload(picker(), [gif, big], { applyAccept: false });
      expect(chosen()).toBeNull();
      expect(picker().getAttribute("aria-invalid")).toBe("true");
      const described = describedText(picker());
      expect(described).toContain(
        "「anim.gif」は JPEG・PNG・WebP の画像ではないため、追加しませんでした。",
      );
      expect(described).toContain("「big.png」は 5MB を超えているため、追加しませんでした。");

      await userEvent.upload(picker(), [
        pngFile("1.png"),
        pngFile("2.png"),
        pngFile("3.png"),
        pngFile("4.png"),
      ]);
      expect(within(chosen()!).getAllByRole("listitem")).toHaveLength(3);
      expect(describedText(picker())).toContain(
        "画像は3枚まで添付できます。1枚は追加しませんでした。",
      );
    });

    test("API が画像を断ったら（中身の種類が違う など）、画像を選ぶ欄に結び付けてフォーカスを移す", async () => {
      await openWith(siteTask({ myProgress: inProgress }), {
        [`POST /api/tasks/${T1}/participation/submission`]: [
          () =>
            Response.json(
              {
                ok: false,
                error: "invalid_input",
                issues: [
                  {
                    code: "custom",
                    path: ["images", 0],
                    message: "添付できる画像は JPEG・PNG・WebP だけです",
                  },
                ],
              },
              { status: 400 },
            ),
        ],
      });
      await userEvent.upload(picker(), [pngFile("fake.png")]);
      await userEvent.type(field(), "成果");
      await userEvent.click(button("判定をお願いする")!);
      await waitFor(() =>
        expect(describedText(picker())).toContain("添付できる画像は JPEG・PNG・WebP だけです"),
      );
      expect(document.activeElement).toBe(picker());
      expect(field().getAttribute("aria-invalid")).toBeNull();
    });

    test("承認待ちで直すとき、添付済みの画像を残すか選べ、新しい画像と、読んだ版を一緒に送る", async () => {
      const fetchMock = await openWith(
        siteTask({
          myProgress: myProgress("submitted"),
          submission: saved("最初", 3, [image("img-1"), image("img-2", "image/jpeg")]),
        }),
        {
          [`PUT /api/tasks/${T1}/participation/submission`]: [
            () => Response.json(saved("最初", 4, [image("img-2"), image("img-3")])),
          ],
          [`GET /api/tasks/${T1}`]: [
            ok(
              siteTask({
                myProgress: myProgress("submitted"),
                submission: saved("最初", 4, [image("img-2"), image("img-3")]),
              }),
            ),
          ],
        },
      );
      // 直す前は、提出した画像として並べる
      expect(await screen.findByRole("list", { name: "提出した画像" })).toBeTruthy();
      await userEvent.click(button("内容を直す")!);
      const list = chosen()!;
      expect(list.textContent).toContain("添付済みの画像 1（PNG・2KB）");
      expect(list.textContent).toContain("添付済みの画像 2（JPEG・2KB）");
      await userEvent.click(
        within(list).getByRole("button", { name: "取り消す（添付済みの画像 1）" }),
      );
      await userEvent.upload(picker(), [pngFile("new.png")]);
      await userEvent.click(button("直した内容を保存する")!);
      await findResult("提出した内容を直しました");
      expect(bodiesOf(fetchMock, "PUT")).toEqual([
        { body: "最初", images: ["new.png"], keepImageIds: ["img-2"], revision: "3" },
      ]);
    });

    test("「やめる」で、選び直した画像も捨てる", async () => {
      await openWith(
        siteTask({
          myProgress: myProgress("submitted"),
          submission: saved("最初", 1, [image("img-1")]),
        }),
      );
      await userEvent.click(button("内容を直す")!);
      await userEvent.click(
        within(chosen()!).getByRole("button", { name: "取り消す（添付済みの画像 1）" }),
      );
      await userEvent.click(button("やめる")!);
      await userEvent.click(button("内容を直す")!);
      expect(chosen()!.textContent).toContain("添付済みの画像 1");
    });

    test("取り下げたあとは、前に添付した画像を残したまま出し直せる", async () => {
      const fetchMock = await openWith(
        siteTask({ myProgress: inProgress, submission: saved("前の内容", 2, [image("img-1")]) }),
        {
          [`POST /api/tasks/${T1}/participation/submission`]: [
            () => Response.json(myProgress("submitted")),
          ],
          [`GET /api/tasks/${T1}`]: [
            ok(
              siteTask({
                myProgress: myProgress("submitted"),
                submission: saved("前の内容", 3, [image("img-1")]),
              }),
            ),
          ],
        },
      );
      expect(chosen()!.textContent).toContain("添付済みの画像 1");
      await userEvent.click(button("判定をお願いする")!);
      await findResult("判定をお願いしました");
      expect(bodiesOf(fetchMock, "POST")).toEqual([{ body: "前の内容", keepImageIds: ["img-1"] }]);
    });

    test("直している途中にほかの画面で直されていたら（409 edit_conflict）、入力中の内容を残し、最新の内容を出して送り直せる", async () => {
      const fetchMock = await openWith(
        siteTask({ myProgress: myProgress("submitted"), submission: saved("最初", 1) }),
        {
          [`PUT /api/tasks/${T1}/participation/submission`]: [
            fail("edit_conflict", 409),
            () => Response.json(myProgress("submitted")),
          ],
          [`GET /api/tasks/${T1}`]: [
            ok(siteTask({ myProgress: myProgress("submitted"), submission: saved("別の画面", 2) })),
            ok(siteTask({ myProgress: myProgress("submitted"), submission: saved("書きかけ", 3) })),
          ],
        },
      );
      await userEvent.click(button("内容を直す")!);
      const field = within(myCard()).getByRole("textbox") as HTMLTextAreaElement;
      await userEvent.clear(field);
      await userEvent.type(field, "書きかけ");
      await userEvent.click(button("直した内容を保存する")!);
      const result = await findResult("提出した内容を直せませんでした");
      expect(describedText(result)).toContain("ほかの画面で、提出した内容が変わっていました。");
      expect(describedText(result)).toContain("入力中の内容と選んだ画像は残しています");
      // いま保存されている内容を出し、入力欄は書きかけのまま
      expect(await within(myCard()).findByText("別の画面")).toBeTruthy();
      expect((within(myCard()).getByRole("textbox") as HTMLTextAreaElement).value).toBe("書きかけ");
      // 送り直すと、読み直した版（2）で送る
      await userEvent.click(button("直した内容を保存する")!);
      await findResult("提出した内容を直しました");
      expect(bodiesOf(fetchMock, "PUT").at(-1)).toMatchObject({ body: "書きかけ", revision: "2" });
    });
  });
});

test("Discord で提出するタスクの判定の依頼は、本文 {} で送る", async () => {
  const fetchMock = await openWith(taskDetail({ myProgress: inProgress }), {
    [`POST /api/tasks/${T1}/participation/submission`]: [
      () => Response.json(myProgress("submitted")),
    ],
    [`GET /api/tasks/${T1}`]: [ok(taskDetail({ myProgress: myProgress("submitted") }))],
  });
  await userEvent.click(button("判定をお願いする")!);
  await findResult("判定をお願いしました");
  const [, init] = fetchMock.mock.calls.find(([input]) =>
    String(input).endsWith("/participation/submission"),
  )!;
  expect(JSON.parse(String(init?.body))).toEqual({});
});

describe("差し戻しの知らせ（#78）", () => {
  const returned = { returnedAt: "2026-12-18T15:05:00.000Z", note: "集合写真を\n足してください" };

  test("参加中なら、差し戻された日・直してほしい点（改行を保つ）・次にすることを出す", async () => {
    await openWith(taskDetail({ myProgress: inProgress, adminReturn: returned }));
    const card = myCard();
    expect(within(card).getByText("運営が判定の依頼を差し戻しました")).toBeTruthy();
    expect(within(card).getByText(/差し戻された日/).textContent).toBe("差し戻された日: 12月19日");
    expect(within(card).getByText(/集合写真を/).textContent).toBe("集合写真を\n足してください");
    expect(within(card).getByText(/参加は続いています/)).toBeTruthy();
    expect(button("判定をお願いする")).not.toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("差し戻されていなければ出さない", async () => {
    await openWith(taskDetail({ myProgress: inProgress }));
    expect(screen.queryByText("運営が判定の依頼を差し戻しました")).toBeNull();
  });
});

describe("承認を取り消されたことの知らせ（#78）", () => {
  const approvalReversedAt = "2026-12-18T15:05:00.000Z";

  test("承認待ちに戻っているあいだ、取り消された日と、ポイントが差し引かれたことを出す", async () => {
    await openWith(taskDetail({ myProgress: myProgress("submitted"), approvalReversedAt }));
    const card = myCard();
    expect(within(card).getByText("運営が承認を取り消しました")).toBeTruthy();
    expect(within(card).getByText(/取り消された日/).textContent).toBe("取り消された日: 12月19日");
    expect(within(card).getByText(/ポイントは差し引かれ/)).toBeTruthy();
    expect(within(card).getByText("運営の確認を待っています。")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  test("ふつうの承認待ちには出さない", async () => {
    await openWith(taskDetail({ myProgress: myProgress("submitted") }));
    expect(screen.queryByText("運営が承認を取り消しました")).toBeNull();
  });
});

describe("締め切りや募集の終了のあとでも判定をお願いできることの案内（#78）", () => {
  const note = "締め切りや募集の終了のあとでも、参加中の人は判定をお願いできます。";
  const closed = { recruitmentStatus: "closed" } as const;

  test.each([
    ["締め切りがある", { closesAt: "2026-12-31T09:00:00.000Z" }],
    ["運営が募集を終了した", { ...closed, closedReasons: ["manual" as const] }],
  ])("%s タスクの参加中の人に出す", async (_, fields) => {
    await openWith(taskDetail({ myProgress: inProgress, ...fields }));
    expect(within(myCard()).getByText(note)).toBeTruthy();
  });

  test("締め切りがなく募集中か満員のとき・参加していないとき・承認待ちのときは出さない", async () => {
    await openWith(
      taskDetail({ myProgress: inProgress, ...closed, closedReasons: ["capacity_reached"] }),
    );
    expect(screen.queryByText(note)).toBeNull();
    cleanup();
    const closesAt = "2026-12-31T09:00:00.000Z";
    await openWith(taskDetail({ closesAt }));
    expect(screen.queryByText(note)).toBeNull();
    cleanup();
    await openWith(taskDetail({ closesAt, myProgress: myProgress("submitted") }));
    expect(screen.queryByText(note)).toBeNull();
  });
});
