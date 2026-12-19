import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { type Handler, deferred, me, mockApi, publicUser, renderApp } from "../../test/fake-api";
import { T1, memberTask, taskDetail } from "../../test/tasks";

// 読み込みに失敗した画面で「もう一度読み込む」を押すと、ボタンが読み込み中の表示に替わって消える。
// フォーカスを body に落とさないよう、押したらページの h1 へ移し、読み込みが済んでもそこに残すことを、画面ごとに確かめる
// （読み込み中と表示のあいだで h1 が作り直されると、フォーカスが外れるため）。

const U1 = "00000000-0000-4000-8000-0000000000b1";
const admin = { ...me, isAdmin: true };
const week = {
  weekStart: "2026-12-13T15:00:00.000Z",
  nextWeekStart: "2026-12-20T15:00:00.000Z",
};
const emptyRanking = () =>
  Response.json({
    period: "week",
    ...week,
    entries: [],
    truncated: false,
    me: { rank: null, points: 0 },
  });

/** 1 回目は 500、2 回目は止めておき、あとで success を返す */
function failThenHold(success: () => Response) {
  const held = deferred<Response>();
  let calls = 0;
  const handler: Handler = () => {
    calls++;
    return calls === 1 ? new Response(null, { status: 500 }) : held.promise;
  };
  return { handler, release: () => held.resolve(success()) };
}

/** 画面ごとの場合。others は、その画面がほかに読む API */
type Case = {
  page: string;
  path: string;
  key: string;
  success: () => Response;
  others: Record<string, Handler>;
  before: string;
  after: string;
  loaded: string;
};

test.each<Case>([
  {
    page: "タスク一覧",
    path: "/tasks",
    key: "GET /api/tasks",
    success: () => Response.json({ items: [memberTask()], truncated: false }),
    others: { "GET /api/ranking": emptyRanking },
    before: "タスク",
    after: "タスク",
    loaded: "部室の掃除",
  },
  {
    page: "タスク詳細",
    path: `/tasks/${T1}`,
    key: `GET /api/tasks/${T1}`,
    success: () => Response.json(taskDetail()),
    others: {},
    before: "タスク",
    // 読み込みが済むと、同じ h1 の文がタスク名に変わる
    after: "部室の掃除",
    loaded: "机と床をきれいにする",
  },
  {
    page: "ユーザーのページ",
    path: `/users/${U1}`,
    key: `GET /api/users/${U1}`,
    success: () =>
      Response.json({
        user: publicUser(U1, "あおい"),
        totalPoints: 0,
        weekPoints: 0,
        totalRank: null,
        weekRank: null,
        history: { items: [], nextCursor: null },
      }),
    others: {},
    before: "ユーザーのページ",
    after: "あおい さんのページ",
    loaded: "まだ、ポイントを獲得していません。",
  },
  {
    page: "運営のメンバー（失敗からのやり直しで、読み込み中に戻る）",
    path: "/admin/members",
    key: "GET /api/admin/members",
    success: () => Response.json({ items: [] }),
    others: { "GET /api/auth/me": () => Response.json({ user: admin }) },
    before: "メンバー",
    after: "メンバー",
    loaded: "まだ誰もログインしていません。",
  },
])(
  "$page: やり直しを押すと h1 へフォーカスを移し、読み込みが済んでもそこに残す",
  async ({ path, key, success, others, before, after, loaded }) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const api = failThenHold(success);
    mockApi({ ...others, [key]: api.handler });
    renderApp(path);

    await userEvent.click(await screen.findByRole("button", { name: "もう一度読み込む" }));
    const heading = screen.getByRole("heading", { level: 1, name: before });
    // 応答を止めたまま: 読み込み中を出し、フォーカスは h1 にある
    expect(screen.getByText("読み込み中…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();
    expect(document.activeElement).toBe(heading);

    await act(async () => api.release());
    expect(await screen.findByText(loaded)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: after })).toBe(heading);
    expect(document.activeElement).toBe(heading);
  },
);

test("ホームのあいさつの数字のやり直しも、押したら h1 へフォーカスを移す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const api = failThenHold(() =>
    Response.json({
      user: me,
      totalPoints: 0,
      weekPoints: 15,
      totalRank: null,
      weekRank: null,
      activeTasks: [],
      adminReleasedTasks: [],
      history: { items: [], nextCursor: null },
    }),
  );
  mockApi({
    "GET /api/me/summary": api.handler,
    "GET /api/timeline": () => Response.json({ items: [], nextCursor: null }),
    "GET /api/ranking": emptyRanking,
  });
  renderApp("/");

  await userEvent.click(await screen.findByRole("button", { name: "もう一度読み込む" }));
  const heading = screen.getByRole("heading", { level: 1, name: "ホーム" });
  expect(document.activeElement).toBe(heading);
  await act(async () => api.release());
  expect(await screen.findByText("今週", { selector: "dt" })).toBeTruthy();
  expect(document.activeElement).toBe(heading);
});
