import type { PublicUser, User } from "@app/shared";
import { render } from "@testing-library/react";
import {
  type Location,
  MemoryRouter,
  type NavigateFunction,
  useLocation,
  useNavigate,
} from "react-router";
import { vi } from "vitest";
import { App } from "../src/App";
import { AuthProvider } from "../src/auth";

// 画面のテストで、API の代わりに応答を返す道具。
// fetch を差し替え、「GET /api/ranking」のようなメソッドとパスで応答を振り分ける。
// 同じ Response は 2 回読めないので、呼ばれるたびに関数から新しい Response を作る。

/** お知らせの未読の件数の API。ページを移るたびにベルが読む */
export const UNREAD_COUNT_KEY = "GET /api/notifications/unread-count";

/** 承認待ちの件数の API。運営の画面では、ナビがページを移るたびに読む */
export const PENDING_COUNT_KEY = "GET /api/admin/submissions/count";

export type Handler = (url: URL) => Response | Promise<Response>;

/** ログイン中の本人として使うユーザー */
export const me: User = {
  id: "00000000-0000-4000-8000-00000000000e",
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
    const handler = routes[key];
    // ログイン状態の確認は、どのページでも呼ばれるので、用意がなければログイン中として答える
    if (!handler && key === "GET /api/auth/me") return Response.json({ user: me });
    // お知らせの未読の件数も、ログイン中はヘッダーのベルがどのページでも読むので、用意がなければ 0 件として答える
    if (!handler && key === UNREAD_COUNT_KEY) return Response.json({ count: 0 });
    // 運営の画面では、ナビが承認待ちの件数を読むので、用意がなければ 0 件として答える
    if (!handler && key === PENDING_COUNT_KEY) return Response.json({ count: 0 });
    // ホームは開いているあいだお祝いを聞くので、用意がなければ「お祝いはない」と答える（お祝いは EncounterCelebration.test.tsx で確かめる）
    if (!handler && key === "GET /api/me/encounter-grants") {
      return Response.json({ items: [], hasMore: false });
    }
    if (!handler) throw new Error(`テストで用意していない API が呼ばれました: ${key}`);
    // 本物の fetch と同じく、signal が中止されたら（期限切れなど）応答を待たずに失敗する
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    if (!signal) return handler(url);
    signal.throwIfAborted();
    return Promise.race([
      handler(url),
      new Promise<never>((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      ),
    ]);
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

/** ルーターの移動の関数を、テストから使えるよう外へ渡す */
function CaptureNavigate({ onReady }: { onReady: (navigate: NavigateFunction) => void }) {
  onReady(useNavigate());
  return null;
}

/** いまの場所（パス・クエリ・#）を、テストから見られるよう外へ渡す */
function CaptureLocation({ onChange }: { onChange: (location: Location) => void }) {
  onChange(useLocation());
  return null;
}

/**
 * ログイン済みの状態で、アプリ全体を指定した URL から表示する（ルートの登録も一緒に確かめる）。
 * 返す navigate で、表示したまま別の URL へ移れる（移ったあとの表示は findBy で待つ）。back() は履歴を 1 つ戻る。
 * location() は、いまの場所を「パス + クエリ + #」の文字列で返す
 */
export function renderApp(path: string) {
  let navigate: NavigateFunction = () => {};
  let current: Location | null = null;
  const result = render(
    <MemoryRouter initialEntries={[path]}>
      <CaptureNavigate onReady={(n) => (navigate = n)} />
      <CaptureLocation onChange={(l) => (current = l)} />
      <AuthProvider>
        <App />
      </AuthProvider>
    </MemoryRouter>,
  );
  return {
    ...result,
    navigate: (to: string) => navigate(to),
    back: () => navigate(-1),
    location: () => {
      const l = current as Location | null;
      return l ? l.pathname + l.search + l.hash : "";
    },
  };
}

/** 応答を止めておき、あとで返せる Promise を作る（応答待ちのあいだの操作を試すため） */
export function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}
