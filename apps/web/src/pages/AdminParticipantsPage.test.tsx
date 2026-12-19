import type { AdminParticipant, AdminParticipantsResponse } from "@app/shared";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, expect, test, vi } from "vitest";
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
  grant:
    status === "completed"
      ? { entryId: `entry-${id}`, points: 25, createdAt: "2026-12-03T00:00:00.000Z" }
      : null,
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
      type: "contribution",
      rewardPoints: 25,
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
          </Routes>
        </WhenLoggedIn>
      </AuthProvider>
    </MemoryRouter>,
  );
}

const rowOf = (name: string) => screen.getByText(name).closest("li")!;
const buttonNames = (name: string) =>
  within(rowOf(name))
    .queryAllByRole("button")
    .map((button) => button.textContent);

test("状態ごとに出せる操作だけを出し、完了には付けたポイントを出す。自分の分は操作できない", async () => {
  renderPage();
  expect(await screen.findByRole("heading", { name: "参加者: 紹介文を書く" })).toBeTruthy();
  // 上限で切っていなければ、案内は出さない
  expect(screen.queryByText(/人までを表示しています/)).toBeNull();

  expect(rowOf("桃 花子").textContent).toContain("参加中");
  expect(buttonNames("桃 花子")).toEqual(["非承認にする"]);
  expect(rowOf("梅 次郎").textContent).toContain("承認待ち");
  expect(buttonNames("梅 次郎")).toEqual(["承認する", "非承認にする"]);
  expect(rowOf("桜 三郎").textContent).toContain("25 ポイント（2026/12/03 09:00 に承認）");
  expect(buttonNames("桜 三郎")).toEqual(["承認を取り消す"]);
  expect(buttonNames("運営 太郎")).toEqual([]);
  expect(rowOf("運営 太郎").textContent).toContain("自分の分は操作できません");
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

  await userEvent.click(within(rowOf("桜 三郎")).getByRole("button", { name: "承認を取り消す" }));
  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", { name: "取り消しを確定する" }),
  );
  expect((await screen.findByRole("status")).textContent).toContain(
    "桜 三郎 さんの「紹介文を書く」の承認を取り消し、承認待ちに戻しました。",
  );
  expect(await within(rowOf("桜 三郎")).findByRole("button", { name: "承認する" })).toBeTruthy();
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

  await userEvent.click(within(rowOf("桜 三郎")).getByRole("button", { name: "承認を取り消す" }));
  await userEvent.click(
    within(rowOf("桜 三郎")).getByRole("button", { name: "取り消しを確定する" }),
  );
  expect((await screen.findByRole("alert")).textContent).toContain(
    "この承認はすでに取り消されています",
  );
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
