import type { PublicUser, User } from "@app/shared";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { vi } from "vitest";
import { App } from "../src/App";
import { AuthProvider } from "../src/auth";

// 画面のテストで、API の代わりに応答を返す道具。
// fetch を差し替え、「GET /api/ranking」のようなメソッドとパスで応答を振り分ける。
// 同じ Response は 2 回読めないので、呼ばれるたびに関数から新しい Response を作る。

export type Handler = (url: URL) => Response | Promise<Response>;

/** ログイン中の本人として使うユーザー */
export const me: User = {
  id: "user-me",
  githubUsername: "me-gh",
  name: "自分",
  avatarUrl: null,
  isAdmin: false,
};

export function publicUser(id: string, name: string | null = null): PublicUser {
  return { id, githubUsername: `${id}-gh`, name, avatarUrl: null };
}

/** fetch を差し替える。登録していないパスが呼ばれたら、テストが気づけるよう例外にする */
export function mockApi(routes: Record<string, Handler>) {
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const raw = input instanceof Request ? input.url : String(input);
    const url = new URL(raw, "http://localhost");
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const key = `${method} ${url.pathname}`;
    // ログイン状態の確認は、どのページでも呼ばれるので決まった応答を返す
    if (key === "GET /api/auth/me") return Response.json({ user: me });
    const handler = routes[key];
    if (!handler) throw new Error(`テストで用意していない API が呼ばれました: ${key}`);
    return handler(url);
  });
  vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);
  return fetchMock;
}

/** fetchMock の呼び出しのうち、指定したパスへのものの URL を返す */
export function callsTo(fetchMock: ReturnType<typeof mockApi>, pathname: string): URL[] {
  return fetchMock.mock.calls
    .map(
      ([input]) =>
        new URL(input instanceof Request ? input.url : String(input), "http://localhost"),
    )
    .filter((url) => url.pathname === pathname);
}

/** ログイン済みの状態で、アプリ全体を指定した URL から表示する（ルートの登録も一緒に確かめる） */
export function renderApp(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
}

/** 応答を止めておき、あとで返せる Promise を作る（応答待ちのあいだの操作を試すため） */
export function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
