import { act, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { expect, test } from "vitest";
import { callsTo, deferred, me, mockApi } from "../test/fake-api";
import { AuthProvider, useAuth } from "./auth";
import { routes } from "./routes";

// ログイン中の人の読み直し（refresh）の重なりと、古い応答の扱い。画面からの使われ方は App.test.tsx と NotificationsPage.test.tsx で確かめる

const user = (name: string, isAdmin = false) => Response.json({ user: { ...me, name, isAdmin } });

/** /api/auth/me の応答を止めておき、呼ばれた順に返せるようにする */
function holdMe() {
  const calls: ReturnType<typeof deferred<Response>>[] = [];
  const fetchMock = mockApi({
    "GET /api/auth/me": () => {
      const call = deferred<Response>();
      calls.push(call);
      return call.promise;
    },
    "POST /api/auth/logout": () => Response.json({ ok: true }),
  });
  const answer = (index: number, response: Response) =>
    act(async () => calls[index]!.resolve(response));
  return { calls, answer, fetchMock };
}

/** AuthProvider の中身を取り出す。auth() はいまの値 */
function renderAuth() {
  let current: ReturnType<typeof useAuth> | null = null;
  function Probe() {
    current = useAuth();
    return (
      <p>{current.status.state === "ready" ? (current.me?.name ?? "未ログイン") : "確認中"}</p>
    );
  }
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
  return () => current!;
}

test("StrictMode で運営の画面を開いても、読み直しは 1 回だけで、応答を待ってから決める", async () => {
  const { calls, answer, fetchMock } = holdMe();
  const router = createMemoryRouter(routes, { initialEntries: ["/admin"] });
  render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
  // 最初の確認は、StrictMode が effect を 2 回動かすので 2 回送られる（先のほうの応答は使わない）
  await waitFor(() => expect(calls).toHaveLength(2));
  await answer(0, user("自分"));
  await answer(1, user("自分"));
  await waitFor(() => expect(calls).toHaveLength(3));
  expect(router.state.location.pathname).toBe("/admin");

  await answer(2, user("自分", true));
  expect(await screen.findByRole("heading", { level: 1, name: "運営画面" })).toBeTruthy();
  expect(callsTo(fetchMock, "/api/auth/me")).toHaveLength(3);
});

test("読み直しが重なっても通信は 1 回で、どちらも応答のあとに終わる。終わったあとは、また読み直せる", async () => {
  const { calls, answer } = holdMe();
  const auth = renderAuth();
  await answer(0, user("前"));

  const done: string[] = [];
  void auth()
    .refresh()
    .then(() => done.push("先"));
  void auth()
    .refresh()
    .then(() => done.push("後"));
  await act(async () => {});
  expect(calls).toHaveLength(2);
  expect(done).toEqual([]);

  await answer(1, user("後"));
  expect(done).toEqual(["先", "後"]);
  expect(screen.getByText("後")).toBeTruthy();

  // 失敗しても終わり、いまの表示は変わらない
  const failed = auth().refresh();
  expect(calls).toHaveLength(3);
  await answer(2, new Response(null, { status: 500 }));
  await failed;
  expect(screen.getByText("後")).toBeTruthy();
  void auth().refresh();
  expect(calls).toHaveLength(4);
});

test("ログアウトより前に始めた読み直しは、あとから届いても使わない。そのあとの読み直しにも使い回さない", async () => {
  const { calls, answer } = holdMe();
  const auth = renderAuth();
  await answer(0, user("前"));
  void auth().refresh();
  await act(() => auth().logout());
  expect(screen.getByText("未ログイン")).toBeTruthy();

  void auth().refresh();
  expect(calls).toHaveLength(3);
  await answer(1, user("古い"));
  expect(screen.getByText("未ログイン")).toBeTruthy();
  // 古いほうが終わっても、進行中の新しいほうの記録は消えない
  void auth().refresh();
  expect(calls).toHaveLength(3);
  await answer(2, user("新しい"));
  expect(screen.getByText("新しい")).toBeTruthy();
});

test("確認し直す（reload）より前に始めた読み直しは、あとから届いても使わない", async () => {
  const { calls, answer } = holdMe();
  const auth = renderAuth();
  await answer(0, user("前"));
  void auth().refresh();
  act(() => auth().reload());
  expect(calls).toHaveLength(3);
  await answer(1, user("古い"));
  expect(screen.getByText("確認中")).toBeTruthy();
  await answer(2, user("新しい"));
  expect(screen.getByText("新しい")).toBeTruthy();
});
