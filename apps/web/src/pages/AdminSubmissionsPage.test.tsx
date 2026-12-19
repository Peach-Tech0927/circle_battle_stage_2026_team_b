import type { AdminRecentGrant, AdminSubmission } from "@app/shared";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
import { describedText, findResult } from "../../test/result";
import { spokenText, visibleText } from "../../test/text";
import { AuthProvider, useAuth } from "../auth";
import { AdminSubmissionsPage } from "./AdminSubmissionsPage";

// 承認画面。fetch を差し替え、URL とメソッドで応答を決める（ログイン状態の確認と一覧の読み込みが入り混じるため、呼ばれた順では決めない）

const me = {
  id: "admin-1",
  githubUsername: "admin",
  name: "運営 太郎",
  avatarUrl: null,
  isAdmin: true,
};

const user = (id: string, name: string | null) => ({
  id,
  githubUsername: `gh-${id}`,
  name,
  avatarUrl: null,
});

const submission = (id: string, name: string, title: string): AdminSubmission => ({
  progressId: id,
  user: user(`user-${id}`, name),
  task: {
    id: `task-${id}`,
    title,
    type: "contribution",
    rewardPoints: 30,
    submissionMethod: "discord",
  },
  joinedAt: "2026-12-01T00:00:00.000Z",
  // 日本時間では 2026年12月10日 09:00
  submittedAt: "2026-12-10T00:00:00.000Z",
});

const recentGrant = (id: string, name: string, title: string): AdminRecentGrant => ({
  entryId: id,
  points: 20,
  createdAt: "2026-12-11T03:30:00.000Z",
  progressId: `progress-${id}`,
  taskId: `task-${id}`,
  taskTitle: title,
  submissionMethod: "discord",
  user: user(`user-${id}`, name),
});

type Handler = (path: string, method: string) => Response | Promise<Response>;

const fetchMock = vi.fn<typeof fetch>();
let handler: Handler;
/** 呼ばれた API（メソッドとパス）。ログイン状態の確認は除く */
let calls: string[];
/** POST で送った本文（JSON として読んだもの。本文がなければ null）を、送った順に */
let postBodies: unknown[];

/** 承認待ちと最近の承認の中身。GET はこの値を返す（その時点の値で応答を作る） */
let server: {
  submissions: AdminSubmission[];
  /** 承認待ちを上限で切ったかどうか。省くと false */
  submissionsTruncated?: boolean;
  recent: AdminRecentGrant[];
};

function defaultHandler(path: string, method: string): Response | Promise<Response> {
  if (path === "/api/admin/submissions") {
    return Response.json({
      items: server.submissions,
      truncated: server.submissionsTruncated ?? false,
    });
  }
  if (path === "/api/admin/recent-grants") return Response.json({ items: server.recent });
  throw new Error(`想定していない呼び出し: ${method} ${path}`);
}

beforeEach(() => {
  calls = [];
  postBodies = [];
  server = { submissions: [], recent: [] };
  handler = defaultHandler;
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, "http://localhost").pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    if (path === "/api/auth/me") return Response.json({ user: me });
    calls.push(`${method} ${path}`);
    if (method === "POST") {
      postBodies.push(typeof init?.body === "string" ? JSON.parse(init.body) : null);
    }
    return handler(path, method);
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
});

/** ログイン状態の確認が終わってから中身を出す（App の WaitForAuth の代わり） */
function WhenLoggedIn({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  return me ? children : null;
}

async function renderPage() {
  render(
    <MemoryRouter>
      <AuthProvider>
        <WhenLoggedIn>
          <AdminSubmissionsPage />
        </WhenLoggedIn>
      </AuthProvider>
    </MemoryRouter>,
  );
  await screen.findByRole("heading", { name: /承認待ち（/ });
}

/** 承認待ちの一覧の中で、その名前の人の行 */
function rowOf(name: string) {
  const list = screen.getByRole("heading", { name: /承認待ち（/ }).closest("section")!;
  return within(list).getByText(name).closest("li")!;
}

function recentRowOf(name: string) {
  const list = screen.getByRole("heading", { name: "最近の承認" }).closest("section")!;
  return within(list).getByText(name).closest("li")!;
}

/** あとから応答を返せる Promise */
function deferred() {
  let resolve: (res: Response) => void = () => {};
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

const countOf = (call: string) => calls.filter((c) => c === call).length;

test("承認待ちの一覧に、メンバー・タスク・種類・配点・依頼の日時（日本時間）が出る", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  await renderPage();

  const row = rowOf("桃 花子");
  expect(within(row).getByRole("link", { name: "写真を撮る" }).getAttribute("href")).toBe(
    "/admin/tasks/task-p1/participants",
  );
  // 名前はメンバー画面と同じく、そのユーザーのページへのリンク
  expect(within(row).getByRole("link", { name: "桃 花子" }).getAttribute("href")).toBe(
    "/users/user-p1",
  );
  expect(row.textContent).toContain("貢献タスク");
  // ポイントと日時は、メンバー画面と同じ書き方。ポイントは読み上げでは「30ポイント」
  expect(visibleText(row)).toContain("配点30pt依頼の日時");
  expect(spokenText(row)).toContain("配点30ポイント依頼の日時");
  expect(row.textContent).toContain("2026年12月10日 09:00");
  // 同じ名前のボタンが行の数だけ並ぶので、読み上げでは誰の何への操作かを添える
  expect(
    within(row).getByRole("button", { name: "承認する（桃 花子 さんの「写真を撮る」）" }),
  ).toBeTruthy();
  expect(
    within(row).getByRole("button", { name: "非承認にする（桃 花子 さんの「写真を撮る」）" }),
  ).toBeTruthy();
  // 上限で切っていなければ、案内は出さない
  expect(screen.queryByText(/件までを表示しています/)).toBeNull();
});

test("承認待ちを上限で切ったときは、一覧の下に古い順で切ったことを出す", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  server.submissionsTruncated = true;
  await renderPage();

  const note = screen.getByText("依頼が古い順に 200 件までを表示しています。");
  // 承認待ちの一覧と同じ枠の中の、一覧のあとに置く
  const list = rowOf("桃 花子").closest("ul")!;
  expect(list.parentElement!.contains(note)).toBe(true);
  expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("上限で切った一覧で 1 件承認しても、切ったことの案内は残る", async () => {
  server.submissions = [
    submission("p1", "桃 花子", "写真を撮る"),
    submission("p2", "梅 次郎", "紹介文"),
  ];
  server.submissionsTruncated = true;
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/approve") {
      server.submissions = server.submissions.filter((item) => item.progressId !== "p1");
      return Response.json({
        ok: true,
        progressId: "p1",
        status: "completed",
        entry: {
          id: "e1",
          userId: "user-p1",
          points: 30,
          taskTitle: "写真を撮る",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "承認する（桃 花子 さんの「写真を撮る」）",
    }),
  );
  await findResult("承認しました");
  await waitFor(() => expect(countOf("GET /api/admin/submissions")).toBe(2));
  await waitFor(() => expect(screen.queryByText("桃 花子")).toBeNull());
  expect(rowOf("梅 次郎")).toBeTruthy();
  expect(screen.getByText("依頼が古い順に 200 件までを表示しています。")).toBeTruthy();
});

test("一覧が空なら、そのことを伝える", async () => {
  await renderPage();
  expect(screen.getByText("承認待ちの参加はありません。")).toBeTruthy();
  expect(screen.getByText("まだ承認したものはありません。")).toBeTruthy();
});

test("自分の分にはボタンを出さず、理由を出す", async () => {
  server.submissions = [
    { ...submission("p1", "", "写真を撮る"), user: { ...user(me.id, "運営 太郎") } },
  ];
  server.recent = [{ ...recentGrant("e1", "", "紹介文"), user: { ...user(me.id, "自分") } }];
  await renderPage();

  const row = rowOf("運営 太郎");
  expect(within(row).queryByRole("button")).toBeNull();
  expect(row.textContent).toContain("自分の分は承認できません");
  const recent = recentRowOf("自分");
  expect(within(recent).queryByRole("button")).toBeNull();
  expect(recent.textContent).toContain("自分の分は取り消せません");
});

test("承認すると、結果を出して一覧を読み直す", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/approve") {
      server.submissions = [];
      return Response.json({
        ok: true,
        progressId: "p1",
        status: "completed",
        // 一覧を読んだあとに配点が変わっていても、応答の点数を出す
        entry: {
          id: "e1",
          userId: "user-p1",
          points: 45,
          taskTitle: "写真を撮る",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "承認する（桃 花子 さんの「写真を撮る」）",
    }),
  );

  // 結果の見出しが囲みの名前、本文が説明になり、囲みにフォーカスが移る
  const result = await findResult("承認しました");
  expect(describedText(result)).toBe("桃 花子 さんの「写真を撮る」を承認しました（+45pt）。");
  expect(await screen.findByText("承認待ちの参加はありません。")).toBeTruthy();
  expect(countOf("POST /api/admin/progress/p1/approve")).toBe(1);
  expect(countOf("GET /api/admin/submissions")).toBe(2);
});

test("非承認は行の中に確認を出し、やめると API を呼ばず、押したボタンにフォーカスが戻る", async () => {
  server.submissions = [
    submission("p1", "桃 花子", "写真を撮る"),
    submission("p2", "梅 次郎", "紹介文"),
  ];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/reject") {
      server.submissions = server.submissions.filter((item) => item.progressId !== "p1");
      return Response.json({ ok: true, progressId: "p1", status: "released" });
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  const rejectButton = within(rowOf("桃 花子")).getByRole("button", {
    name: "非承認にする（桃 花子 さんの「写真を撮る」）",
  });
  await userEvent.click(rejectButton);
  // 確認は押した行の中に、問いかけを名前にしたまとまりとして出る。
  // フォーカスは問いかけの文に移す（確定のボタンに移すと、Enter を続けて押しただけで確定してしまう）
  const row = rowOf("桃 花子");
  const question = "桃 花子 さんの「写真を撮る」を非承認にしますか？";
  const group = within(row).getByRole("group", { name: question });
  expect(document.activeElement).toBe(within(group).getByText(question));
  expect(within(group).getByRole("button", { name: "非承認を確定する" })).toBeTruthy();
  // 元に戻せるかどうかを伝える
  expect(
    within(group).getByText(
      "参加が取り消されます。運営からは元に戻せません。続けるにはメンバーが参加し直す必要があり、満員や締め切り後だと参加し直せません。直して出し直してもらうときは、「差し戻す」を使ってください。",
    ),
  ).toBeTruthy();
  // 確認は結果を知らせる status の中には置かない
  expect(group.closest("[role=status]")).toBeNull();
  // 確認を開いているあいだは、ほかの行の操作を受け付けない
  const otherApprove = within(rowOf("梅 次郎")).getByRole("button", {
    name: "承認する（梅 次郎 さんの「紹介文」）",
  });
  expect(otherApprove.getAttribute("aria-disabled")).toBe("true");
  await userEvent.click(otherApprove);
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);

  // やめると、確認が消えて押したボタンにフォーカスが戻る
  await userEvent.click(within(row).getByRole("button", { name: "やめる" }));
  expect(within(rowOf("桃 花子")).queryByRole("button", { name: "非承認を確定する" })).toBeNull();
  expect(document.activeElement).toBe(rejectButton);
  expect(otherApprove.getAttribute("aria-disabled")).toBe("false");

  // Esc でもやめられる
  await userEvent.click(rejectButton);
  await userEvent.keyboard("{Escape}");
  expect(within(rowOf("桃 花子")).queryByRole("button", { name: "非承認を確定する" })).toBeNull();
  expect(document.activeElement).toBe(rejectButton);
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);

  // 確定すると送る
  await userEvent.click(rejectButton);
  await userEvent.click(within(rowOf("桃 花子")).getByRole("button", { name: "非承認を確定する" }));
  // 押した行は消えるので、フォーカスは結果の表示に移す（findResult が確かめる）
  const result = await findResult("非承認にしました");
  expect(describedText(result)).toBe("桃 花子 さんの「写真を撮る」を非承認にしました。");
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /api/admin/progress/p1/reject"]);
  await waitFor(() => expect(screen.queryByText("桃 花子")).toBeNull());
});

test("最近の承認は、確認のうえで取り消せる", async () => {
  server.recent = [recentGrant("e1", "桃 花子", "紹介文")];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/point-entries/e1/reverse") {
      server.recent = [];
      server.submissions = [submission("progress-e1", "桃 花子", "紹介文")];
      return Response.json({
        ok: true,
        progressId: "progress-e1",
        status: "submitted",
        entry: {
          id: "r1",
          userId: "user-e1",
          points: -20,
          taskTitle: "紹介文",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  const recent = recentRowOf("桃 花子");
  expect(within(recent).getByRole("link", { name: "桃 花子" }).getAttribute("href")).toBe(
    "/users/user-e1",
  );
  expect(visibleText(recent)).toContain("付けたポイント20pt承認の日時");
  expect(spokenText(recent)).toContain("付けたポイント20ポイント承認の日時");
  expect(recent.textContent).toContain("2026年12月11日 12:30");
  await userEvent.click(
    within(recent).getByRole("button", { name: "承認を取り消す（桃 花子 さんの「紹介文」）" }),
  );
  expect(
    within(recentRowOf("桃 花子")).getByText(
      "20pt を差し引き、承認待ちに戻します。もう一度承認すれば、ポイントを付け直せます。",
    ),
  ).toBeTruthy();
  expect(countOf("POST /api/admin/point-entries/e1/reverse")).toBe(0);
  await userEvent.click(
    within(recentRowOf("桃 花子")).getByRole("button", { name: "取り消しを確定する" }),
  );
  const result = await findResult("承認を取り消しました");
  expect(describedText(result)).toBe(
    "桃 花子 さんの「紹介文」の承認を取り消し、承認待ちに戻しました。",
  );
  // 取り消した参加は承認待ちに戻る
  expect(
    await screen.findByRole("button", { name: "承認する（桃 花子 さんの「紹介文」）" }),
  ).toBeTruthy();
  expect(screen.getByText("まだ承認したものはありません。")).toBeTruthy();
});

test("409 が返ったら、理由を出して一覧を読み直す", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/approve") {
      // ほかの運営が先に承認していた
      server.submissions = [];
      return Response.json({ ok: false, error: "invalid_state" }, { status: 409 });
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "承認する（桃 花子 さんの「写真を撮る」）",
    }),
  );

  const result = await findResult("承認できませんでした");
  expect(describedText(result)).toContain("状態が変わっています");
  expect(await screen.findByText("承認待ちの参加はありません。")).toBeTruthy();
  expect(countOf("GET /api/admin/submissions")).toBe(2);
});

test("応答を待つあいだは、ほかのボタンを押しても送らない", async () => {
  server.submissions = [
    submission("p1", "桃 花子", "写真を撮る"),
    submission("p2", "梅 次郎", "紹介文"),
  ];
  const pending = deferred();
  handler = (path, method) => (method === "POST" ? pending.promise : defaultHandler(path, method));
  await renderPage();

  const approveP1 = within(rowOf("桃 花子")).getByRole("button", {
    name: "承認する（桃 花子 さんの「写真を撮る」）",
  });
  await userEvent.click(approveP1);
  await userEvent.click(approveP1);
  await userEvent.click(
    within(rowOf("梅 次郎")).getByRole("button", {
      name: "非承認にする（梅 次郎 さんの「紹介文」）",
    }),
  );
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([
    "POST /api/admin/progress/p1/approve",
  ]);
  expect(approveP1.getAttribute("aria-disabled")).toBe("true");

  pending.resolve(Response.json({ ok: false, error: "invalid_state" }, { status: 409 }));
  await findResult("承認できませんでした");
  expect(approveP1.getAttribute("aria-disabled")).toBe("false");
});

test("先に始めた読み直しの応答が遅れて届いても、あとの操作の結果を上書きしない", async () => {
  server.submissions = [
    submission("p1", "桃 花子", "写真を撮る"),
    submission("p2", "梅 次郎", "紹介文"),
  ];
  /** 1 回目の操作のあとの読み直し。止めておき、2 回目の操作のあとで古い中身を返す */
  const slowReload = deferred();
  let submissionsGets = 0;
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/approve") {
      return Response.json({
        ok: true,
        progressId: "p1",
        status: "completed",
        entry: {
          id: "e1",
          userId: "user-p1",
          points: 30,
          taskTitle: "写真を撮る",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    if (method === "POST" && path === "/api/admin/progress/p2/reject") {
      server.submissions = [];
      return Response.json({ ok: true, progressId: "p2", status: "released" });
    }
    if (path === "/api/admin/submissions") {
      submissionsGets++;
      if (submissionsGets === 2) return slowReload.promise;
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "承認する（桃 花子 さんの「写真を撮る」）",
    }),
  );
  await findResult("承認しました");
  await userEvent.click(
    within(rowOf("梅 次郎")).getByRole("button", {
      name: "非承認にする（梅 次郎 さんの「紹介文」）",
    }),
  );
  await userEvent.click(within(rowOf("梅 次郎")).getByRole("button", { name: "非承認を確定する" }));
  expect(await screen.findByText("承認待ちの参加はありません。")).toBeTruthy();
  expect(submissionsGets).toBe(3);

  // 1 回目の読み直しの応答（p2 がまだ承認待ちだった時点の中身）が、いまごろ届く
  slowReload.resolve(Response.json({ items: [submission("p2", "梅 次郎", "紹介文")] }));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(screen.getByText("承認待ちの参加はありません。")).toBeTruthy();
  expect(screen.queryByText("梅 次郎")).toBeNull();
});

test("一覧を読めなければ、やり直しのボタンを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  handler = (path, method) =>
    fail ? new Response(null, { status: 500 }) : defaultHandler(path, method);
  render(
    <MemoryRouter>
      <AuthProvider>
        <WhenLoggedIn>
          <AdminSubmissionsPage />
        </WhenLoggedIn>
      </AuthProvider>
    </MemoryRouter>,
  );
  expect((await screen.findByRole("alert")).textContent).toContain("一覧を読み込めませんでした");
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
  expect(await screen.findByText("承認待ちの参加はありません。")).toBeTruthy();
});

test("一覧の読み込みで 401 なら、通信の問題ではなくログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  // 片方だけが 401 でも、ログインし直す案内にする
  handler = (path, method) =>
    path === "/api/admin/recent-grants"
      ? Response.json({ ok: false, error: "unauthorized" }, { status: 401 })
      : defaultHandler(path, method);
  render(
    <MemoryRouter>
      <AuthProvider>
        <WhenLoggedIn>
          <AdminSubmissionsPage />
        </WhenLoggedIn>
      </AuthProvider>
    </MemoryRouter>,
  );
  expect((await screen.findByRole("alert")).textContent).toContain("ログインの期限が切れました");
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();
});

test("操作で 401 が返ったら、ログインし直す案内を出してそこへフォーカスを移し、一覧は読み直さない", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) =>
    method === "POST"
      ? Response.json({ ok: false, error: "unauthorized" }, { status: 401 })
      : defaultHandler(path, method);
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "承認する（桃 花子 さんの「写真を撮る」）",
    }),
  );

  const result = await findResult("ログインの期限が切れました");
  expect(describedText(result)).toBe("ログインし直してください。");
  expect(within(result).getByRole("button", { name: "ログインし直す" })).toBeTruthy();
  expect(countOf("GET /api/admin/submissions")).toBe(1);
});

test("操作で 429（操作が多すぎる）が返ったら、少し待つよう案内し、一覧は読み直さない", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) =>
    method === "POST"
      ? Response.json({ ok: false, error: "rate_limited" }, { status: 429 })
      : defaultHandler(path, method);
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "承認する（桃 花子 さんの「写真を撮る」）",
    }),
  );

  const result = await findResult("承認できませんでした");
  expect(describedText(result)).toBe("操作が多すぎます。少し待ってからもう一度お試しください。");
  expect(countOf("GET /api/admin/submissions")).toBe(1);
});

test("非承認を確定したら、応答が返るまで確認を開いたまま「送信中…」を出し、返ったら閉じて結果へフォーカスを移す", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  const pending = deferred();
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/reject") {
      server.submissions = [];
      return pending.promise;
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  await userEvent.click(
    within(rowOf("桃 花子")).getByRole("button", {
      name: "非承認にする（桃 花子 さんの「写真を撮る」）",
    }),
  );
  await userEvent.click(within(rowOf("桃 花子")).getByRole("button", { name: "非承認を確定する" }));

  const question = "桃 花子 さんの「写真を撮る」を非承認にしますか？";
  const group = screen.getByRole("group", { name: question });
  expect(within(group).getByRole("button", { name: "送信中…" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  // 送ったあとは、やめる・Esc を受け付けない
  await userEvent.keyboard("{Escape}");
  expect(screen.getByRole("group", { name: question })).toBeTruthy();

  pending.resolve(Response.json({ ok: true, progressId: "p1", status: "released" }));
  await findResult("非承認にしました");
  expect(screen.queryByRole("group", { name: question })).toBeNull();
});

// ---- 非承認の確認の中の、メンバーに伝える理由（#65） ----

const REASON_LABEL = "メンバーに伝える理由（任意、200 文字まで）";
const QUESTION = "桃 花子 さんの「写真を撮る」を非承認にしますか？";

/** 非承認の確認を開く。押したボタンを返す */
async function openReject() {
  const opener = within(rowOf("桃 花子")).getByRole("button", {
    name: "非承認にする（桃 花子 さんの「写真を撮る」）",
  });
  await userEvent.click(opener);
  return opener;
}

/** 非承認の API が呼ばれたら一覧から消して成功を返す */
function rejectSucceeds() {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/reject") {
      server.submissions = [];
      return Response.json({ ok: true, progressId: "p1", status: "released" });
    }
    return defaultHandler(path, method);
  };
}

test("非承認の確認に理由の欄があり、補足と残り文字数が結び付き、Tab は 問いかけ → 欄 → 確定 → やめる の順", async () => {
  rejectSucceeds();
  await renderPage();
  await openReject();

  const group = screen.getByRole("group", { name: QUESTION });
  const field = within(group).getByLabelText(REASON_LABEL);
  expect(field.tagName).toBe("TEXTAREA");
  // 黙って切らないよう、maxLength は付けない
  expect(field.getAttribute("maxlength")).toBeNull();
  expect(describedText(field)).toBe(
    "理由はメンバーの画面と、運営の参加者の画面に表示されます。 残り200文字",
  );
  expect(field.getAttribute("aria-invalid")).toBeNull();

  // 開いたときのフォーカスは、いままでどおり問いかけの文
  expect(document.activeElement).toBe(within(group).getByText(QUESTION));
  await userEvent.tab();
  expect(document.activeElement).toBe(field);
  await userEvent.tab();
  expect(document.activeElement).toBe(
    within(group).getByRole("button", { name: "非承認を確定する" }),
  );
  await userEvent.tab();
  expect(document.activeElement).toBe(within(group).getByRole("button", { name: "やめる" }));
});

test("理由を書いて確定すると、整えた理由を本文で送る。改行も送れる", async () => {
  rejectSucceeds();
  await renderPage();
  await openReject();

  const field = screen.getByLabelText(REASON_LABEL);
  await userEvent.click(field);
  // Enter は確定ではなく改行になる
  await userEvent.type(field, "  提出物が{Enter}見つかりません  ");
  // 前後の空白は数えない（「提出物が」+ 改行 +「見つかりません」で 12 文字）
  expect(describedText(field)).toContain("残り188文字");
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);

  await userEvent.click(screen.getByRole("button", { name: "非承認を確定する" }));
  await findResult("非承認にしました");
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /api/admin/progress/p1/reject"]);
  expect(postBodies).toEqual([{ reason: "提出物が\n見つかりません" }]);
});

test("理由を書かずに確定すると、理由なし（null）で送る", async () => {
  rejectSucceeds();
  await renderPage();
  await openReject();
  await userEvent.type(screen.getByLabelText(REASON_LABEL), "   ");
  await userEvent.click(screen.getByRole("button", { name: "非承認を確定する" }));
  await findResult("非承認にしました");
  expect(postBodies).toEqual([{ reason: null }]);
});

test("200 文字を超えて確定すると、送らずに欄にエラーを付けてフォーカスを移し、直し始めたらエラーを消す", async () => {
  rejectSucceeds();
  await renderPage();
  await openReject();

  const field = screen.getByLabelText(REASON_LABEL);
  await userEvent.click(field);
  await userEvent.paste("あ".repeat(201));
  expect(describedText(field)).toContain("1文字多すぎます");
  // 入力は切らずにそのまま残す
  expect(field).toHaveProperty("value", "あ".repeat(201));

  const confirmButton = screen.getByRole("button", { name: "非承認を確定する" });
  await userEvent.click(confirmButton);
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);
  expect(field.getAttribute("aria-invalid")).toBe("true");
  expect(describedText(field)).toContain("＊理由は200文字以内にしてください");
  expect(document.activeElement).toBe(field);
  // 確認は開いたまま
  expect(screen.getByRole("group", { name: QUESTION })).toBeTruthy();

  await userEvent.keyboard("{Backspace}");
  expect(field.getAttribute("aria-invalid")).toBeNull();
  expect(describedText(field)).not.toContain("＊");
  await userEvent.click(confirmButton);
  await findResult("非承認にしました");
  expect(postBodies).toEqual([{ reason: "あ".repeat(200) }]);
});

test("送信中は理由の欄を readOnly にし（disabled にはしない）、返ったら確認ごと閉じる", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  const pending = deferred();
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/reject") {
      server.submissions = [];
      return pending.promise;
    }
    return defaultHandler(path, method);
  };
  await renderPage();
  await openReject();
  const field = screen.getByLabelText(REASON_LABEL);
  await userEvent.type(field, "理由");
  await userEvent.click(screen.getByRole("button", { name: "非承認を確定する" }));

  expect(screen.getByRole("button", { name: "送信中…" })).toBeTruthy();
  expect(field).toHaveProperty("readOnly", true);
  expect(field).toHaveProperty("disabled", false);
  // 送信中は欄の中で Esc を押しても閉じない
  field.focus();
  await userEvent.keyboard("{Escape}");
  expect(screen.getByRole("group", { name: QUESTION })).toBeTruthy();

  pending.resolve(Response.json({ ok: true, progressId: "p1", status: "released" }));
  await findResult("非承認にしました");
  expect(screen.queryByLabelText(REASON_LABEL)).toBeNull();
});

test("理由の欄で Esc を押すと確認が閉じて書きかけは消え、開き直すと空の欄から始まる", async () => {
  rejectSucceeds();
  await renderPage();
  const opener = await openReject();
  await userEvent.type(screen.getByLabelText(REASON_LABEL), "書きかけ");
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: QUESTION })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(calls.filter((c) => c.startsWith("POST"))).toEqual([]);

  await userEvent.click(opener);
  expect(screen.getByLabelText(REASON_LABEL)).toHaveProperty("value", "");
});

test("サーバーが理由を 400 で断ったら、結果の表示で伝える", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/reject") {
      return Response.json({ ok: false, error: "invalid_input", issues: [] }, { status: 400 });
    }
    return defaultHandler(path, method);
  };
  await renderPage();
  await openReject();
  await userEvent.type(screen.getByLabelText(REASON_LABEL), "理由");
  await userEvent.click(screen.getByRole("button", { name: "非承認を確定する" }));
  const result = await findResult("非承認にできませんでした");
  expect(describedText(result)).toContain("メンバーに伝える理由を受け付けられませんでした");
});

test("承認の取り消しの確認には、理由の欄を出さない", async () => {
  server.recent = [recentGrant("e1", "桃 花子", "紹介文")];
  await renderPage();
  await userEvent.click(
    within(recentRowOf("桃 花子")).getByRole("button", { name: /承認を取り消す/ }),
  );
  expect(screen.getByRole("group", { name: /承認を取り消しますか/ })).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("日本語の変換中の Esc では確認を閉じない（変換の取り消しで、書きかけを消さない）", async () => {
  rejectSucceeds();
  await renderPage();
  await openReject();
  const field = screen.getByLabelText(REASON_LABEL);
  await userEvent.type(field, "書きかけ");
  fireEvent.keyDown(field, { key: "Escape", isComposing: true });
  expect(screen.getByRole("group", { name: QUESTION })).toBeTruthy();
  expect(field).toHaveProperty("value", "書きかけ");
  fireEvent.keyDown(field, { key: "Escape" });
  expect(screen.queryByRole("group", { name: QUESTION })).toBeNull();
});

test("サイトで提出するタスクの行は、承認・非承認のボタンの代わりに提出物の詳細へのリンクを出す（#75）", async () => {
  const site = submission("p1", "桃 花子", "自己紹介を書く");
  server.submissions = [
    { ...site, task: { ...site.task, type: "growth", submissionMethod: "site" } },
    submission("p2", "梅 次郎", "写真を撮る"),
  ];
  await renderPage();

  const row = rowOf("桃 花子");
  const link = within(row).getByRole("link", {
    name: "提出物を見る（桃 花子 さんの「自己紹介を書く」）",
  });
  expect(link.getAttribute("href")).toBe("/admin/submissions/p1");
  expect(within(row).queryByRole("button")).toBeNull();
  // Discord で提出するタスクの行は、いままでどおりボタンを出す
  expect(within(rowOf("梅 次郎")).getByRole("button", { name: /承認する/ })).toBeTruthy();
  expect(within(rowOf("梅 次郎")).queryByRole("link", { name: /提出物を見る/ })).toBeNull();
});

test("承認は本文 {} で送る（Discord で提出するタスクは版を送らない）", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/progress/p1/approve") {
      server.submissions = [];
      return Response.json({
        ok: true,
        progressId: "p1",
        status: "completed",
        entry: {
          id: "e1",
          userId: "user-p1",
          points: 30,
          taskTitle: "写真を撮る",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  await renderPage();
  await userEvent.click(within(rowOf("桃 花子")).getByRole("button", { name: /承認する/ }));
  await findResult("承認しました");
  expect(postBodies).toEqual([{}]);
});

test("最近の承認がクイズ（#75）の付与なら、取り消すと参加中に戻ることを伝える", async () => {
  server.recent = [{ ...recentGrant("e1", "桃 花子", "ももポのクイズ"), submissionMethod: "quiz" }];
  handler = (path, method) => {
    if (method === "POST" && path === "/api/admin/point-entries/e1/reverse") {
      server.recent = [];
      return Response.json({
        ok: true,
        progressId: "progress-e1",
        status: "in_progress",
        entry: {
          id: "r1",
          userId: "user-e1",
          points: -20,
          taskTitle: "ももポのクイズ",
          createdAt: "2026-12-12T00:00:00.000Z",
        },
      });
    }
    return defaultHandler(path, method);
  };
  await renderPage();

  await userEvent.click(
    within(recentRowOf("桃 花子")).getByRole("button", {
      name: "承認を取り消す（桃 花子 さんの「ももポのクイズ」）",
    }),
  );
  expect(
    within(recentRowOf("桃 花子")).getByText(
      "20pt を差し引き、参加中に戻します。メンバーがもう一度全問正解すれば、ポイントが付き直します。",
    ),
  ).toBeTruthy();
  await userEvent.click(
    within(recentRowOf("桃 花子")).getByRole("button", { name: "取り消しを確定する" }),
  );
  expect(describedText(await findResult("承認を取り消しました"))).toBe(
    "桃 花子 さんの「ももポのクイズ」の承認を取り消し、参加中に戻しました。",
  );
});

// 差し戻し（#78）

const reasonBox = () => screen.getByRole("textbox", { name: /直してほしい点/ });

test("差し戻しは、直してほしい点を書いて確定すると送り、行を一覧から外して結果を出す", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  handler = (path, method) => {
    if (method === "POST") {
      server.submissions = [];
      return Response.json({ ok: true, progressId: "p1", status: "in_progress" });
    }
    return defaultHandler(path, method);
  };
  await renderPage();
  await userEvent.click(within(rowOf("桃 花子")).getByRole("button", { name: /差し戻す/ }));
  const confirm = screen.getByRole("group", {
    name: "桃 花子 さんの「写真を撮る」を差し戻しますか？",
  });
  expect(confirm.textContent).toContain("参加は続く");
  expect(reasonBox().getAttribute("aria-required")).toBe("true");
  await userEvent.type(reasonBox(), " 集合写真を足してください ");
  await userEvent.click(screen.getByRole("button", { name: "差し戻しを確定する" }));

  expect(describedText(await findResult("差し戻しました"))).toContain("参加中に戻しました");
  expect(calls).toContain("POST /api/admin/progress/p1/return");
  expect(postBodies).toEqual([{ reason: "集合写真を足してください" }]);
  expect(screen.getByText("承認待ちの参加はありません。")).toBeTruthy();
});

test("直してほしい点が空（空白だけ）なら、送らずに欄にエラーを付けてフォーカスを移す", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  await renderPage();
  await userEvent.click(within(rowOf("桃 花子")).getByRole("button", { name: /差し戻す/ }));
  await userEvent.type(reasonBox(), "  ");
  await userEvent.click(screen.getByRole("button", { name: "差し戻しを確定する" }));
  expect(screen.getByText("＊直してほしい点を入力してください")).toBeTruthy();
  expect(document.activeElement).toBe(reasonBox());
  expect(describedText(reasonBox())).toContain("直してほしい点を入力してください");
  expect(postBodies).toEqual([]);
});

test("非承認の確認では、参加し直せないことがあると伝え、差し戻しを案内する", async () => {
  server.submissions = [submission("p1", "桃 花子", "写真を撮る")];
  await renderPage();
  await userEvent.click(within(rowOf("桃 花子")).getByRole("button", { name: /非承認にする/ }));
  expect(screen.getByText(/満員や締め切り後だと参加し直せません/).textContent).toContain(
    "「差し戻す」を使ってください",
  );
});
