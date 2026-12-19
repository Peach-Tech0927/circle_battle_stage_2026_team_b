import type { AdminParticipant, AdminParticipantsResponse } from "@app/shared";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { spokenText, visibleText } from "../../test/text";
import { AuthProvider, useAuth } from "../auth";
import { AdminParticipantsPage } from "./AdminParticipantsPage";

// タスクごとの参加者の画面。fetch を差し替え、URL とメソッドで応答を決める

/** テストで使うタスクの ID。本番と同じく UUID の形にする */
const TASK_ID = "00000000-0000-4000-8000-0000000000c1";

const me = {
  id: "admin-1",
  githubUsername: "admin",
  name: "運営 太郎",
  avatarUrl: null,
  isAdmin: true,
};

const participant = (
  id: string,
  name: string,
  status: AdminParticipant["status"],
  userId = `user-${id}`,
): AdminParticipant => ({
  progressId: id,
  status,
  user: { id: userId, githubUsername: `gh-${id}`, name, avatarUrl: null },
  joinedAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-02T00:00:00.000Z",
  lastReturn: null,
  grant:
    status === "completed"
      ? { entryId: `entry-${id}`, points: 25, createdAt: "2026-12-03T00:00:00.000Z" }
      : null,
  hasSubmission: false,
  quizAttemptCount: 0,
});

let server: AdminParticipantsResponse | null;
let calls: string[];
let handler: (path: string, method: string) => Response | Promise<Response>;

function defaultHandler(path: string, method: string) {
  if (method === "GET" && path === `/api/admin/tasks/${TASK_ID}/participants`) {
    return server
      ? Response.json(server)
      : Response.json({ ok: false, error: "not_found" }, { status: 404 });
  }
  throw new Error(`想定していない呼び出し: ${method} ${path}`);
}

beforeEach(() => {
  calls = [];
  handler = defaultHandler;
  server = {
    task: {
      id: TASK_ID,
      title: "紹介文を書く",
      description: "200 文字で書く。\n写真を 1 枚付ける。",
      type: "contribution",
      rewardPoints: 25,
      submissionMethod: "discord",
      status: "open",
      closedReasons: [],
    },
    participants: [
      participant("p1", "桃 花子", "in_progress"),
      participant("p2", "梅 次郎", "submitted"),
      participant("p3", "桜 三郎", "completed"),
      participant("p4", "運営 太郎", "completed", me.id),
    ],
    truncated: false,
    released: [],
    releasedTruncated: false,
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, "http://localhost").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === "/api/auth/me") return Response.json({ user: me });
    calls.push(`${method} ${path}`);
    return handler(path, method);
  });
});

function WhenLoggedIn({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  return me ? children : null;
}

function renderPage(taskId = TASK_ID) {
  render(
    <MemoryRouter initialEntries={[`/admin/tasks/${taskId}/participants`]}>
      <AuthProvider>
        <WhenLoggedIn>
          <Routes>
            <Route path="/admin/tasks/:taskId/participants" element={<AdminParticipantsPage />} />
            <Route path="/admin/tasks" element={<p>タスクの一覧</p>} />
          </Routes>
        </WhenLoggedIn>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const rowOf = (name: string) => screen.getByText(name).closest("li")!;
/** 行の操作ボタンの見える文字（読み上げ用に添えた「（◯◯ さんの『タスク名』）」は除く） */
const buttonNames = (name: string) =>
  within(rowOf(name))
    .queryAllByRole("button")
    .map((button) => visibleText(button));

test("状態ごとに出せる操作だけを出し、完了には付けたポイントを出す。自分の分は操作できない", async () => {
  renderPage();
  expect(await screen.findByRole("heading", { name: "参加者: 紹介文を書く" })).toBeTruthy();
  // 戻る先は、タスクの一覧
  expect(screen.getByRole("link", { name: "タスクの一覧へ" }).getAttribute("href")).toBe(
    "/admin/tasks",
  );
  // 上限で切っていなければ、案内は出さない
  expect(screen.queryByText(/人までを表示しています/)).toBeNull();

  expect(rowOf("桃 花子").textContent).toContain("参加中");
  // 参加中の人は「参加から外す」、承認待ちの人は「非承認にする」（呼ぶ API は同じ）
  expect(buttonNames("桃 花子")).toEqual(["参加から外す"]);
  expect(rowOf("梅 次郎").textContent).toContain("承認待ち");
  expect(buttonNames("梅 次郎")).toEqual(["承認する", "差し戻す", "非承認にする"]);
  // ポイントと日時は、メンバー画面と同じ書き方。ポイントは読み上げでは「25ポイント」
  expect(visibleText(rowOf("桜 三郎"))).toContain("25pt（2026年12月3日 09:00 に承認）");
  expect(spokenText(rowOf("桜 三郎"))).toContain("25ポイント（2026年12月3日 09:00 に承認）");
  expect(rowOf("桜 三郎").textContent).toContain("参加した日時2026年12月1日 09:00");
  // 名前はメンバー画面と同じく、そのユーザーのページへのリンク
  expect(within(rowOf("桜 三郎")).getByRole("link", { name: "桜 三郎" }).getAttribute("href")).toBe(
    "/users/user-p3",
  );
  expect(buttonNames("桜 三郎")).toEqual(["承認を取り消す"]);
  expect(buttonNames("運営 太郎")).toEqual([]);
  // 読み上げでは、誰の何への操作かを添える
  expect(
    within(rowOf("梅 次郎")).getByRole("button", {
      name: "承認する（梅 次郎 さんの「紹介文を書く」）",
    }),
  ).toBeTruthy();
  expect(rowOf("運営 太郎").textContent).toContain("自分の分は操作できません");
});

test("参加中の人は「参加から外す」で確認してから外し（API は非承認）、結果も同じ言葉で出す", async () => {
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/reject") {
      server!.participants.splice(0, 1);
      return Response.json({ ok: true, progressId: "p1", status: "released" });
    }
    return defaultHandler(path, method);
  };
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "参加から外す（桃 花子 さんの「紹介文を書く」）",
    }),
  );
  const question = "桃 花子 さんの「紹介文を書く」を参加から外しますか？";
  const group = within(rowOf("桃 花子")).getByRole("group", { name: question });
  expect(document.activeElement).toBe(within(group).getByText(question));
  expect(
    within(group).getByText(
      "参加が取り消されます。運営からは元に戻せません。続けるにはメンバーが参加し直す必要があり、満員や締め切り後だと参加し直せません。",
    ),
  ).toBeTruthy();
  // 「参加から外す」でも、メンバーに伝える理由を書ける（#65）
  const field = within(group).getByLabelText("メンバーに伝える理由（任意、200 文字まで）");
  await userEvent.type(field, "長く活動がありません");
  const fetchSpy = vi.mocked(globalThis.fetch);
  await userEvent.click(within(group).getByRole("button", { name: "参加から外す" }));

  const result = await findResult("参加から外しました");
  const rejectCall = fetchSpy.mock.calls.find(([input]) =>
    String(input instanceof Request ? input.url : input).includes("/reject"),
  );
  expect(JSON.parse(String(rejectCall?.[1]?.body))).toEqual({ reason: "長く活動がありません" });
  expect(describedText(result)).toBe("桃 花子 さんの「紹介文を書く」を参加から外しました。");
  expect(calls).toContain("POST /api/admin/progress/p1/reject");
});

test("参加から外せなかったときも、同じ言葉で失敗を伝える", async () => {
  handler = (path, method) => {
    if (method === "POST")
      return Response.json({ ok: false, error: "invalid_state" }, { status: 409 });
    return defaultHandler(path, method);
  };
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "参加から外す（桃 花子 さんの「紹介文を書く」）",
    }),
  );
  // 確定ボタンも「参加から外す」（確認のまとまりの中のもの）
  await userEvent.click(
    within(within(rowOf("桃 花子")).getByRole("group")).getByRole("button", {
      name: "参加から外す",
    }),
  );
  const result = await findResult("参加から外せませんでした");
  expect(describedText(result)).toContain("状態が変わっています");
  expect(calls).toContain("POST /api/admin/progress/p1/reject");
});

test("完了した人の承認を、付与の行の ID を指定して取り消し、一覧を読み直す", async () => {
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/point-entries/entry-p3/reverse") {
      server!.participants[2] = participant("p3", "桜 三郎", "submitted");
      return Response.json({
        ok: true,
        progressId: "p3",
        status: "submitted",
        entry: {
          id: "r1",
          userId: "user-p3",
          points: -25,
          taskTitle: "紹介文を書く",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });

  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", {
      name: "承認を取り消す（桜 三郎 さんの「紹介文を書く」）",
    }),
  );
  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", { name: "取り消しを確定する" }),
  );
  const result = await findResult("承認を取り消しました");
  expect(describedText(result)).toBe(
    "桜 三郎 さんの「紹介文を書く」の承認を取り消し、承認待ちに戻しました。",
  );
  expect(
    await within(rowOf("桜 三郎")).findByRole("button", {
      name: "承認する（桜 三郎 さんの「紹介文を書く」）",
    }),
  ).toBeTruthy();
  expect(calls).toContain("POST /api/admin/point-entries/entry-p3/reverse");
  expect(calls.filter((c) => c.startsWith("GET"))).toHaveLength(2);
});

test("取り消しで 409 が返ったら、理由を出して読み直す", async () => {
  handler = (path, method) => {
    if (method === "POST") {
      return Response.json({ ok: false, error: "already_reversed" }, { status: 409 });
    }
    return defaultHandler(path, method);
  };
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });

  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", {
      name: "承認を取り消す（桜 三郎 さんの「紹介文を書く」）",
    }),
  );
  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", { name: "取り消しを確定する" }),
  );
  const result = await findResult("承認を取り消せませんでした");
  expect(describedText(result)).toContain("この承認はすでに取り消されています");
  expect(calls.filter((c) => c.startsWith("GET"))).toHaveLength(2);
});

test("参加者を上限で切ったときは、一覧の下に参加順で切ったことを出す", async () => {
  server!.truncated = true;
  renderPage();
  expect(await screen.findByRole("heading", { name: "参加者: 紹介文を書く" })).toBeTruthy();
  const note = screen.getByText("参加順に 200 人までを表示しています。");
  // 参加者の一覧と同じ枠の中の、一覧のあとに置く
  const list = rowOf("桃 花子").closest("ul")!;
  expect(list.parentElement!.contains(note)).toBe(true);
  expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("タスクがなければ、ページが見つからないと出す", async () => {
  server = null;
  renderPage();
  expect(await screen.findByRole("heading", { name: "ページが見つかりません" })).toBeTruthy();
});

test("募集の状態は、満員・締め切りも反映してメンバーの画面と同じ言葉で出す", async () => {
  const recruitmentOf = async (
    closedReasons: AdminParticipantsResponse["task"]["closedReasons"],
  ) => {
    server!.task = { ...server!.task, closedReasons };
    renderPage();
    await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });
    const text = screen.getByText("募集", { selector: "dt" }).nextElementSibling?.textContent;
    cleanup();
    return text;
  };
  expect(await recruitmentOf([])).toBe("募集中");
  // 手動では終了していない（status は open）が、定員に達している
  expect(await recruitmentOf(["capacity_reached"])).toBe("満員");
  expect(await recruitmentOf(["deadline_passed"])).toBe("募集終了");
  expect(await recruitmentOf(["deadline_passed", "capacity_reached"])).toBe("募集終了");
});

test("URL の ID が ID の形でなければ、API を呼ばずに「見つかりません」を出す", async () => {
  renderPage("..%2F..%2Fsubmissions");
  expect(await screen.findByRole("heading", { level: 1, name: /見つかりません/ })).toBeTruthy();
  expect(calls).toEqual([]);
});

test("一覧の読み込みで 401 なら、ログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  handler = () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  renderPage();
  expect((await screen.findByRole("alert")).textContent).toContain("ログインの期限が切れました");
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();
});

test("サイトで提出するタスクは、承認待ち・完了で提出物があれば詳細へのリンクを出し、承認待ちの承認のボタンは出さない（#75）", async () => {
  server = {
    ...server!,
    task: { ...server!.task, type: "growth", submissionMethod: "site" },
    participants: [
      // 取り下げて参加中に戻った人。内容は残っているが、運営には見せない
      { ...participant("p1", "桃 花子", "in_progress"), hasSubmission: true },
      { ...participant("p2", "梅 次郎", "submitted"), hasSubmission: true },
      { ...participant("p3", "桜 三郎", "completed"), hasSubmission: true },
    ],
  };
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });

  const link = (name: string) => within(rowOf(name)).queryByRole("link", { name: /^提出物を見る/ });
  expect(link("桃 花子")).toBeNull();
  expect(link("梅 次郎")?.getAttribute("href")).toBe("/admin/submissions/p2");
  expect(link("桜 三郎")?.getAttribute("href")).toBe("/admin/submissions/p3");
  // 承認は内容を読める詳細の画面で行う。非承認と、完了の取り消しはここからもできる
  // 承認だけは、提出物を読んでから詳細の画面で行う。差し戻しと非承認は、ここからもできる
  expect(buttonNames("梅 次郎")).toEqual(["差し戻す", "非承認にする"]);
  expect(buttonNames("桜 三郎")).toEqual(["承認を取り消す"]);
});

test("クイズ（#75）のタスクでは回答の回数を出し、承認の取り消しは参加中に戻すことを伝える", async () => {
  server!.task = { ...server!.task, type: "growth", submissionMethod: "quiz" };
  server!.participants = [
    { ...participant("p1", "桃 花子", "in_progress"), quizAttemptCount: 2 },
    { ...participant("p3", "桜 三郎", "completed"), quizAttemptCount: 1 },
  ];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/point-entries/entry-p3/reverse") {
      server!.participants[1] = {
        ...participant("p3", "桜 三郎", "in_progress"),
        quizAttemptCount: 1,
      };
      return Response.json({
        ok: true,
        progressId: "p3",
        status: "in_progress",
        entry: {
          id: "r1",
          userId: "user-p3",
          points: -25,
          taskTitle: "紹介文を書く",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });
  expect(rowOf("桃 花子").textContent).toContain("回答2 回");
  expect(rowOf("桜 三郎").textContent).toContain("回答1 回");

  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", {
      name: "承認を取り消す（桜 三郎 さんの「紹介文を書く」）",
    }),
  );
  expect(rowOf("桜 三郎").textContent).toContain("参加中に戻します");
  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", { name: "取り消しを確定する" }),
  );
  expect(describedText(await findResult("承認を取り消しました"))).toBe(
    "桜 三郎 さんの「紹介文を書く」の承認を取り消し、参加中に戻しました。",
  );
});

test("クイズでないタスクでは、回答の回数を出さない", async () => {
  renderPage();
  await screen.findByRole("heading", { name: "参加者: 紹介文を書く" });
  expect(rowOf("桃 花子").textContent).not.toContain("回答");
});

// タスクそのものの操作（#78）

/** タスクの操作のボタン。行の操作と同じく、読み上げ用にタスク名を添えている */
const taskButton = (name: string) =>
  screen.findByRole("button", { name: `${name}（「紹介文を書く」）` });

/** 送った本文（PATCH の 1 回目） */
function patchBody() {
  const call = vi
    .mocked(globalThis.fetch)
    .mock.calls.find(([, init]) => init?.method?.toUpperCase() === "PATCH");
  return JSON.parse(String(call?.[1]?.body));
}

test("タスクの編集へ移るリンクを出す", async () => {
  renderPage();
  const link = await screen.findByRole("link", { name: "編集（「紹介文を書く」）" });
  expect(link.getAttribute("href")).toBe(`/admin/tasks/${TASK_ID}/edit`);
});

test("募集中なら確認なしで終了でき、読み直すと「再開する」に替わる", async () => {
  handler = (path, method) => {
    if (method === "PATCH" && path === `/api/admin/tasks/${TASK_ID}`) {
      server!.task = { ...server!.task, status: "closed", closedReasons: ["manual"] };
      return Response.json({ ok: true });
    }
    return defaultHandler(path, method);
  };
  renderPage();
  await userEvent.click(await taskButton("募集を終了する"));
  const result = await findResult("募集を終了しました");
  expect(describedText(result)).toContain("参加している人は、続けて判定をお願いできます");
  expect(patchBody()).toEqual({ status: "closed" });
  expect(await taskButton("募集を再開する")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /募集を終了する/ })).toBeNull();
});

test("応答と読み直しを待つあいだは、処理中と分かる文字にし、重ねて操作できない", async () => {
  const patch = deferred<Response>();
  const reloaded = deferred<Response>();
  renderPage();
  await taskButton("募集を終了する");
  handler = (_path, method) => (method === "PATCH" ? patch.promise : reloaded.promise);
  await userEvent.click(await taskButton("募集を終了する"));
  expect((await taskButton("募集を終了中…")).getAttribute("aria-disabled")).toBe("true");

  await act(async () => patch.resolve(Response.json({ ok: true })));
  await findResult("募集を終了しました");
  // 読み直しが終わるまで、古い状態のボタンは押しても送らない
  await userEvent.click(await taskButton("募集を終了する"));
  expect(calls.filter((call) => call.startsWith("PATCH"))).toHaveLength(1);

  server!.task = { ...server!.task, status: "closed", closedReasons: ["manual"] };
  await act(async () => reloaded.resolve(Response.json(server)));
  expect((await taskButton("募集を再開する")).getAttribute("aria-disabled")).toBe("false");
});

test("読み直しに失敗しても、操作を受け付けられる状態に戻る", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderPage();
  await taskButton("募集を終了する");
  handler = (_path, method) =>
    method === "PATCH" ? Response.json({ ok: true }) : new Response(null, { status: 500 });
  await userEvent.click(await taskButton("募集を終了する"));
  await screen.findByText("一覧を読み込めませんでした");
  handler = defaultHandler;
  await userEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
  expect((await taskButton("募集を終了する")).getAttribute("aria-disabled")).toBe("false");
});

test("再開しても締め切り・定員で参加できないままなら、読み直した状態から、次にすることを伝える", async () => {
  // 開いたときは手動の終了だけ。再開するまでに締め切りを過ぎた
  server!.task = { ...server!.task, status: "closed", closedReasons: ["manual"] };
  handler = (path, method) => {
    if (method === "PATCH") {
      server!.task = { ...server!.task, status: "open", closedReasons: ["deadline_passed"] };
      return Response.json({ ok: true });
    }
    return defaultHandler(path, method);
  };
  renderPage();
  await taskButton("募集を再開する");
  expect(screen.queryByText(/新しく参加できません/)).toBeNull();
  await userEvent.click(await taskButton("募集を再開する"));
  await findResult("募集を再開しました");
  expect(patchBody()).toEqual({ status: "open" });
  expect(await screen.findByText(/「編集」で締め切りを変えてください/)).toBeTruthy();
});

test("手動では終了していないタスク（満員など）には「終了する」を出す", async () => {
  server!.task = { ...server!.task, closedReasons: ["capacity_reached"] };
  renderPage();
  expect(await taskButton("募集を終了する")).toBeTruthy();
  expect(screen.getByText(/「編集」で定員を増やしてください/)).toBeTruthy();
});

test("削除は確認してから行い、終わったらタスクの一覧へ移る", async () => {
  handler = (path, method) =>
    method === "DELETE" ? new Response(null, { status: 204 }) : defaultHandler(path, method);
  renderPage();
  await userEvent.click(await taskButton("削除する"));
  expect(screen.getByRole("group", { name: "「紹介文を書く」を削除しますか？" })).toBeTruthy();
  expect(calls.filter((call) => call.startsWith("DELETE"))).toHaveLength(0);
  await userEvent.click(screen.getByRole("button", { name: "削除を確定する" }));
  expect(await screen.findByText("タスクの一覧")).toBeTruthy();
  expect(calls.at(-1)).toBe(`DELETE /api/admin/tasks/${TASK_ID}`);
});

test("ポイントの記録があって削除できなければ、理由と代わりの操作を伝える", async () => {
  handler = (path, method) =>
    method === "DELETE"
      ? Response.json({ ok: false, error: "has_point_entries" }, { status: 409 })
      : defaultHandler(path, method);
  renderPage();
  await userEvent.click(await taskButton("削除する"));
  await userEvent.click(screen.getByRole("button", { name: "削除を確定する" }));
  const result = await findResult("タスクを削除できませんでした");
  expect(describedText(result)).toContain(
    "ポイントの記録があるため削除できません。代わりに、募集を終了してください。",
  );
});

test("承認を決めるための情報として、タスクの説明・GitHub のユーザー名・最後の差し戻しを出す", async () => {
  server!.participants[1]!.lastReturn = {
    returnedAt: "2026-12-04T03:00:00.000Z",
    note: "写真を\n足してください",
  };
  renderPage();
  await screen.findByText("梅 次郎");
  const valueOf = (root: HTMLElement, label: string) =>
    within(root).getByText(label, { selector: "dt" }).nextElementSibling?.textContent;

  expect(screen.getByText("説明", { selector: "dt" }).nextElementSibling?.textContent).toBe(
    "200 文字で書く。\n写真を 1 枚付ける。",
  );
  expect(valueOf(rowOf("梅 次郎"), "GitHub")).toBe("gh-p2");
  expect(valueOf(rowOf("梅 次郎"), "最後の差し戻し")).toBe(
    "2026年12月4日 12:00写真を\n足してください",
  );
  expect(within(rowOf("桃 花子")).queryByText("最後の差し戻し")).toBeNull();
});

test("外れた記録に、外れ方・日時・伝えた理由を出す。辞退には理由の欄を出さず、操作のボタンもない", async () => {
  const released = (
    id: string,
    name: string,
    releasedReason: "member" | "admin",
    note: string | null,
  ) => ({
    progressId: id,
    user: { id: `user-${id}`, githubUsername: `gh-${id}`, name, avatarUrl: null },
    releasedReason,
    joinedAt: "2026-12-01T00:00:00.000Z",
    releasedAt: "2026-12-05T00:00:00.000Z",
    note,
  });
  server!.released = [
    released("r1", "外 一郎", "admin", "連絡がつかないため"),
    released("r2", "外 二郎", "admin", null),
    released("r3", "外 三郎", "member", null),
  ];
  server!.releasedTruncated = true;
  renderPage();

  expect(await screen.findByRole("heading", { name: "外れた記録（3 件）" })).toBeTruthy();
  const pairs = (name: string) =>
    within(rowOf(name))
      .getAllByRole("term")
      .map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
  expect(pairs("外 一郎")).toEqual([
    ["GitHub", "gh-r1"],
    ["外れ方", "運営が外した"],
    ["参加した日時", "2026年12月1日 09:00"],
    ["外れた日時", "2026年12月5日 09:00"],
    ["伝えた理由", "連絡がつかないため"],
  ]);
  expect(pairs("外 二郎").at(-1)).toEqual(["伝えた理由", "なし"]);
  expect(pairs("外 三郎").map(([label]) => label)).not.toContain("伝えた理由");
  expect(pairs("外 三郎")).toContainEqual(["外れ方", "本人が辞退"]);
  expect(buttonNames("外 一郎")).toEqual([]);
  expect(screen.getByText("新しい 200 件までを表示しています。")).toBeTruthy();
});

test("外れた人がいなければ、そう伝える", async () => {
  renderPage();
  expect(await screen.findByRole("heading", { name: "外れた記録（0 件）" })).toBeTruthy();
  expect(screen.getByText("外れた人はいません。")).toBeTruthy();
});
