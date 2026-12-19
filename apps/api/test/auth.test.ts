import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { afterEach, describe, expect, test, vi } from "vitest";
import { sessions, users } from "../src/db/schema";
import { app } from "../src/index";
import { insertNotification, loginAsAdmin, request, send } from "./helpers";

// GitHub でのログイン（/api/auth/login・/api/auth/callback）。本物の GitHub には送らない。
// globalThis.fetch を差し替え、トークンの交換とユーザー情報の取得に偽の応答を返す。
// state の Cookie（oauth_tx）は、ログインの開始で作られるものと同じ形（"<state>.<verifier>"）で直接渡す。

/** helpers.ts の login() の GitHub の ID（1 から増える）とぶつからない、大きな値から増やす */
let nextGithubId = 5_000_000;

type GitHubProfile = {
  id: number;
  login: string;
  name?: string | null;
  avatar_url?: string | null;
};

function githubProfile(overrides: Partial<GitHubProfile> = {}): GitHubProfile {
  const id = nextGithubId++;
  return { id, login: `gh-${id}`, name: null, avatar_url: null, ...overrides };
}

/** GitHub の 2 つの API の代わりに応答を返す */
function mockGitHub(profile: GitHubProfile) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === "https://github.com/login/oauth/access_token") {
      return Response.json({ access_token: "token-not-real" });
    }
    if (url === "https://api.github.com/user") return Response.json(profile);
    throw new Error(`テストで用意していない fetch: ${url}`);
  });
}

/** リクエストの Cookie ヘッダーを組み立てる。値は hono の setCookie と同じくエンコードする */
function cookieHeader(cookies: Record<string, string>): string {
  return Object.entries(cookies)
    .map(([name, value]) => `${name}=${encodeURIComponent(value)}`)
    .join("; ");
}

/** GitHub から戻ってきたときのリクエスト。state と Cookie の state は既定で一致させる */
function callback(cookies: Record<string, string> = {}, query = "code=code-1&state=state-1") {
  return request(`/api/auth/callback?${query}`, {
    headers: { Cookie: cookieHeader({ oauth_tx: "state-1.verifier-1", ...cookies }) },
  });
}

/** GitHub の設定が入った env で /api/auth/login を開く */
function startLogin(query = "", cookie?: string) {
  return app.request(
    `/api/auth/login${query}`,
    { headers: cookie ? { Cookie: cookie } : {} },
    { ...env, GITHUB_CLIENT_ID: "client-id", GITHUB_CLIENT_SECRET: "client-secret" },
  );
}

/** 応答の Set-Cookie のうち、指定した名前のもの */
function setCookieOf(res: Response, name: string): string | undefined {
  return res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
}

/** Set-Cookie が、その Cookie を消すものか（値が空で Max-Age=0） */
function isDeletion(setCookie: string | undefined): boolean {
  return setCookie !== undefined && /^[^=]+=;/.test(setCookie) && /Max-Age=0/i.test(setCookie);
}

async function userByGithubId(githubId: number) {
  const [row] = await drizzle(env.DB).select().from(users).where(eq(users.githubId, githubId));
  return row;
}

async function sessionCountByGithubId(githubId: number): Promise<number> {
  const user = await userByGithubId(githubId);
  if (!user) return 0;
  return (await drizzle(env.DB).select().from(sessions).where(eq(sessions.userId, user.id))).length;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("GET /api/auth/login の戻り先（next）", () => {
  test("使える戻り先は、state とは別の Cookie に入れる。GitHub へ渡す URL には入れない", async () => {
    const res = await startLogin(`?next=${encodeURIComponent("/tasks/abc?x=1#y")}`);
    expect(res.status).toBe(302);

    const next = setCookieOf(res, "oauth_next");
    expect(next).toContain(`oauth_next=${encodeURIComponent("/tasks/abc?x=1#y")}`);
    expect(next).toMatch(/Path=\/api\/auth/);
    expect(next).toMatch(/HttpOnly/);
    expect(next).toMatch(/SameSite=Lax/);
    expect(next).toMatch(/Max-Age=600/);
    // http のローカルでは Secure を付けない（セッションの Cookie と同じ）
    expect(next).not.toMatch(/Secure/);
    // state の Cookie は "<state>.<verifier>" のまま
    expect(setCookieOf(res, "oauth_tx")).toMatch(/^oauth_tx=[\w-]+\.[\w-]+;/);

    const location = res.headers.get("Location") ?? "";
    expect(location).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
    expect(location).not.toContain("tasks");
    expect(new URL(location).searchParams.get("redirect_uri")).toBe(
      "http://localhost/api/auth/callback",
    );
  });

  test("https では Secure を付ける", async () => {
    const res = await app.request(
      `https://app.example/api/auth/login?next=%2Fme`,
      {},
      { ...env, GITHUB_CLIENT_ID: "client-id", GITHUB_CLIENT_SECRET: "client-secret" },
    );
    expect(setCookieOf(res, "oauth_next")).toMatch(/Secure/);
  });

  test.each(["//evil.com", "https://evil.com", "/\\evil.com", "/api/auth/login", "/login"])(
    "使えない戻り先 %j は入れず、前のログインで残った戻り先も消す",
    async (value) => {
      const res = await startLogin(`?next=${encodeURIComponent(value)}`, "oauth_next=%2Fme");
      expect(isDeletion(setCookieOf(res, "oauth_next"))).toBe(true);
    },
  );

  test("戻り先の指定がなければ、前のログインで残った戻り先を消す", async () => {
    const res = await startLogin("", "oauth_next=%2Fme");
    expect(isDeletion(setCookieOf(res, "oauth_next"))).toBe(true);
  });
});

describe("GET /api/auth/callback", () => {
  test("成功したら、Cookie の戻り先へ移り、戻り先と state の Cookie を消す", async () => {
    const profile = githubProfile();
    mockGitHub(profile);
    const res = await callback({ oauth_next: "/tasks/abc?x=1#y" });

    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/tasks/abc?x=1#y");
    expect(isDeletion(setCookieOf(res, "oauth_next"))).toBe(true);
    expect(isDeletion(setCookieOf(res, "oauth_tx"))).toBe(true);
    expect(setCookieOf(res, "session")).toMatch(/^session=[\w-]+;/);
    expect(await sessionCountByGithubId(profile.id)).toBe(1);
  });

  test("http では session を、14 日の Max-Age・HttpOnly・SameSite=Lax・Path=/ で発行する（Secure なし）", async () => {
    mockGitHub(githubProfile());
    const res = await callback();
    const cookies = res.headers.getSetCookie().filter((c) => c.startsWith("session="));
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/Max-Age=1209600/);
    expect(cookies[0]).toMatch(/HttpOnly/);
    expect(cookies[0]).toMatch(/SameSite=Lax/);
    expect(cookies[0]).toMatch(/Path=\//);
    expect(cookies[0]).not.toMatch(/Secure/);
    expect(setCookieOf(res, "__Host-session")).toBeUndefined();
  });

  test("https では __Host-session を Secure・Path=/・Domain なしで発行する", async () => {
    mockGitHub(githubProfile());
    const res = await app.request(
      "https://app.example/api/auth/callback?code=code-1&state=state-1",
      { headers: { Cookie: "oauth_tx=state-1.verifier-1" } },
      env,
    );
    expect(res.headers.get("Location")).toBe("/");
    const cookies = res.headers.getSetCookie().filter((c) => c.startsWith("__Host-session="));
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toMatch(/^__Host-session=[\w-]+;/);
    expect(cookies[0]).toMatch(/; Secure/);
    expect(cookies[0]).toMatch(/Path=\//);
    expect(cookies[0]).toMatch(/Max-Age=1209600/);
    expect(cookies[0]).not.toMatch(/Domain=/i);
    expect(setCookieOf(res, "session")).toBeUndefined();
  });

  test("ログイン中に再ログインしても、前のセッションの延長の Cookie で新しいセッションを上書きしない", async () => {
    // login() の期限は 1 時間先なので、このリクエストの loadUser で延長が起きる
    const before = await loginAsAdmin();
    mockGitHub(githubProfile());
    const res = await callback({ session: before.cookie.replace(/^session=/, "") });
    const cookies = res.headers.getSetCookie().filter((c) => c.startsWith("session="));
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).not.toContain(before.cookie);
    // 前のセッションは消える
    const old = await request("/api/auth/me", { headers: { Cookie: before.cookie } });
    expect(((await old.json()) as { user: unknown }).user).toBeNull();
  });

  test("戻り先の Cookie がなければホームへ移る", async () => {
    mockGitHub(githubProfile());
    const res = await callback();
    expect(res.headers.get("Location")).toBe("/");
  });

  test.each([
    "//evil.com",
    "https://evil.com",
    "/\\evil.com",
    "/\t/evil.com",
    "/.//evil.com",
    "/%2F%2Fevil.com",
    "javascript:alert(1)",
    "/api/auth/login",
    "/login",
    `/${"a".repeat(600)}`,
  ])("書き換えた戻り先の Cookie %j では外へ飛ばず、ホームへ移る", async (value) => {
    mockGitHub(githubProfile());
    const res = await callback({ oauth_next: value });
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("/");
  });

  test("戻り先の Cookie は使い捨て。失敗したときも消す", async () => {
    // state が合わない
    const res = await callback({ oauth_next: "/me" }, "code=code-1&state=other");
    expect(res.headers.get("Location")).toBe("/login?login_error=invalid_state");
    expect(isDeletion(setCookieOf(res, "oauth_next"))).toBe(true);
  });

  test("GitHub の画面でキャンセルされたときも、戻り先の Cookie を消す", async () => {
    const res = await callback({ oauth_next: "/me" }, "error=access_denied&state=state-1");
    expect(res.headers.get("Location")).toBe("/login?login_error=denied");
    expect(isDeletion(setCookieOf(res, "oauth_next"))).toBe(true);
  });

  describe("表示名の整形", () => {
    test.each([
      ["桃 太郎", "桃 太郎"],
      ["  桃 太郎  ", "桃 太郎"],
      ["\u202Eevil\u202C", "evil"],
      ["桃\u2067太\u2069郎\n", "桃太郎"],
      ["a\u0000b\u007fc", "abc"],
      ["", null],
      ["   ", null],
      ["\u200b\u200b", null],
      ["\u202E\u202C", null],
      [null, null],
    ])("GitHub の名前 %j は %j で保存する", async (name, expected) => {
      const profile = githubProfile({ name });
      mockGitHub(profile);
      expect((await callback()).headers.get("Location")).toBe("/");
      expect((await userByGithubId(profile.id))?.name).toBe(expected);
    });
  });

  describe("無効にされた人", () => {
    /** 一度ログインしてユーザーを作り、運営の API で無効にする */
    async function disabledUser() {
      const profile = githubProfile();
      mockGitHub(profile);
      await callback();
      const user = await userByGithubId(profile.id);
      if (!user) throw new Error("ユーザーを作れませんでした");
      const admin = await loginAsAdmin();
      const res = await request(`/api/admin/members/${user.id}/disable`, {
        method: "POST",
        headers: { Cookie: admin.cookie },
      });
      expect(res.status).toBe(200);
      expect(await sessionCountByGithubId(profile.id)).toBe(0);
      return { profile, user, admin };
    }

    test("ログインのコールバックで /login?login_error=disabled へ戻り、セッションを作らない", async () => {
      const { profile } = await disabledUser();
      const res = await callback({ oauth_next: "/me" });
      expect(res.status).toBe(302);
      expect(res.headers.get("Location")).toBe("/login?login_error=disabled");
      expect(setCookieOf(res, "session")).toBeUndefined();
      expect(await sessionCountByGithubId(profile.id)).toBe(0);
      // 戻り先の Cookie は消す
      expect(isDeletion(setCookieOf(res, "oauth_next"))).toBe(true);
    });

    test("再ログインしても無効は解けない（プロフィールの更新はする）", async () => {
      const { profile, user } = await disabledUser();
      const disabledAt = (await userByGithubId(profile.id))?.disabledAt;
      expect(disabledAt).toEqual(expect.any(String));

      vi.restoreAllMocks();
      mockGitHub({ ...profile, login: "renamed", name: "新しい名前" });
      await callback();
      const after = await userByGithubId(profile.id);
      expect(after?.id).toBe(user.id);
      expect(after?.disabledAt).toBe(disabledAt);
      expect(after?.githubUsername).toBe("renamed");
      expect(after?.name).toBe("新しい名前");
    });

    test("ADMIN_GITHUB_IDS に書かれた人でも、無効ならログインできない", async () => {
      const { profile } = await disabledUser();
      const res = await app.request(
        "/api/auth/callback?code=code-1&state=state-1",
        { headers: { Cookie: "oauth_tx=state-1.verifier-1" } },
        { ...env, ADMIN_GITHUB_IDS: String(profile.id) },
      );
      expect(res.headers.get("Location")).toBe("/login?login_error=disabled");
      expect(await sessionCountByGithubId(profile.id)).toBe(0);
    });

    test("解除すると、またログインできる", async () => {
      const { profile, user, admin } = await disabledUser();
      const res = await request(`/api/admin/members/${user.id}/enable`, {
        method: "POST",
        headers: { Cookie: admin.cookie },
      });
      expect(res.status).toBe(200);

      const login = await callback({ oauth_next: "/me" });
      expect(login.headers.get("Location")).toBe("/me");
      expect(await sessionCountByGithubId(profile.id)).toBe(1);
      const cookie = setCookieOf(login, "session")?.split(";")[0] ?? "";
      const me = (await (
        await request("/api/auth/me", { headers: { Cookie: cookie } })
      ).json()) as {
        user: { id: string } | null;
      };
      expect(me.user?.id).toBe(user.id);
    });
  });
});

describe("通知の既読の境界（#61）", () => {
  test("初めてログインした人は、入る前の全員向けの通知が既読の扱いになり、あとから来た通知は未読", async () => {
    await insertNotification({ title: "入る前" });
    const profile = githubProfile();
    mockGitHub(profile);
    const res = await callback();
    expect(res.status).toBe(302);
    const cookie = setCookieOf(res, "session")?.split(";")[0] ?? "";
    const max = await env.DB.prepare("SELECT max(seq) AS seq FROM notifications").first<{
      seq: number;
    }>();
    expect((await userByGithubId(profile.id))?.notificationsReadSeq).toBe(max?.seq);

    const unread = async () =>
      (await (await send("GET", "/api/notifications/unread-count", cookie)).json()) as {
        count: number;
      };
    expect(await unread()).toEqual({ count: 0 });
    await insertNotification({ title: "入ったあと" });
    expect(await unread()).toEqual({ count: 1 });
  });

  test("2 回目以降のログインでは境界を動かさない", async () => {
    const profile = githubProfile();
    mockGitHub(profile);
    await callback();
    const first = (await userByGithubId(profile.id))?.notificationsReadSeq;
    await insertNotification({ title: "再ログインの前" });
    await callback();
    expect((await userByGithubId(profile.id))?.notificationsReadSeq).toBe(first);
  });

  test("/api/auth/me の応答に境界の列は出ない", async () => {
    const profile = githubProfile();
    mockGitHub(profile);
    const res = await callback();
    const cookie = setCookieOf(res, "session")?.split(";")[0] ?? "";
    const me = (await (await request("/api/auth/me", { headers: { Cookie: cookie } })).json()) as {
      user: Record<string, unknown>;
    };
    expect(Object.keys(me.user).sort()).toEqual(
      ["avatarUrl", "githubUsername", "id", "isAdmin", "name"].sort(),
    );
  });
});
