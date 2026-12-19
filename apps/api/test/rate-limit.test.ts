import type { RateLimit } from "@cloudflare/workers-types";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, test, vi } from "vitest";
import wranglerConfig from "../../web/wrangler.jsonc?raw";
import { app } from "../src/index";
import {
  AUTH_RATE_LIMITER,
  RATE_LIMIT_RETRY_AFTER_SECONDS,
  WRITE_RATE_LIMITER,
} from "../src/rate-limit";
import { login, loginAsAdmin, loginAsMember } from "./helpers";

// レート制限（#44、src/rate-limit.ts）。テストの env には Rate Limiting のバインディングが無いので、
// 呼ばれたキーを記録し、キーごとに limit 回まで通す偽のバインディングを、リクエストごとに足して渡す。

function fakeLimiter(limit: number) {
  const counts = new Map<string, number>();
  const keys: string[] = [];
  const limiter: RateLimit = {
    limit: async ({ key }) => {
      keys.push(key);
      const n = (counts.get(key) ?? 0) + 1;
      counts.set(key, n);
      return { success: n <= limit };
    },
  };
  return { limiter, keys };
}

type Limiters = { WRITE_RATE_LIMITER?: RateLimit; AUTH_RATE_LIMITER?: RateLimit };

function send(path: string, init: RequestInit, limiters: Limiters) {
  return app.request(path, init, { ...env, ...limiters });
}

/** 書き込みの例。タスクが無いので 404 になるが、書き込みとして数えられる */
const write = (cookie: string | null, limiters: Limiters) =>
  send(
    "/api/tasks/no-such-task/participation",
    { method: "POST", headers: cookie ? { Cookie: cookie } : {} },
    limiters,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("書き込みのレート制限（ユーザーごと）", () => {
  test("上限を超えたら 429 { ok: false, error: 'rate_limited' } と Retry-After: 60 を返す。キーはユーザーの ID", async () => {
    const member = await loginAsMember();
    const { limiter, keys } = fakeLimiter(2);
    expect((await write(member.cookie, { WRITE_RATE_LIMITER: limiter })).status).toBe(404);
    expect((await write(member.cookie, { WRITE_RATE_LIMITER: limiter })).status).toBe(404);

    const res = await write(member.cookie, { WRITE_RATE_LIMITER: limiter });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("60");
    expect(await res.json()).toEqual({ ok: false, error: "rate_limited" });
    expect(keys).toEqual(Array(3).fill(`user:${member.user.id}`));
  });

  test("PATCH・PUT・DELETE も数える", async () => {
    const admin = await loginAsAdmin();
    const { limiter, keys } = fakeLimiter(100);
    for (const method of ["PATCH", "PUT", "DELETE"]) {
      await send(
        "/api/admin/tasks/no-such-task",
        { method, headers: { Cookie: admin.cookie } },
        { WRITE_RATE_LIMITER: limiter },
      );
    }
    expect(keys).toHaveLength(3);
  });

  test("GET は数えない（上限に達していても読める）", async () => {
    const member = await loginAsMember();
    const { limiter, keys } = fakeLimiter(0);
    const res = await send(
      "/api/tasks",
      { headers: { Cookie: member.cookie } },
      { WRITE_RATE_LIMITER: limiter },
    );
    expect(res.status).toBe(200);
    expect(keys).toEqual([]);
  });

  test("未ログインの書き込みは数えず、今までどおり 401 を返す", async () => {
    const { limiter, keys } = fakeLimiter(0);
    expect((await write(null, { WRITE_RATE_LIMITER: limiter })).status).toBe(401);
    expect(keys).toEqual([]);
  });

  test("運営でない人の運営の API への書き込みは数えず、今までどおり 403 を返す", async () => {
    const member = await loginAsMember();
    const { limiter, keys } = fakeLimiter(0);
    const res = await send(
      "/api/admin/tasks",
      { method: "POST", headers: { Cookie: member.cookie } },
      { WRITE_RATE_LIMITER: limiter },
    );
    expect(res.status).toBe(403);
    expect(keys).toEqual([]);
  });

  test("運営も同じく数え、超えたら 429", async () => {
    const admin = await loginAsAdmin();
    const { limiter, keys } = fakeLimiter(0);
    const res = await send(
      "/api/admin/tasks",
      { method: "POST", headers: { Cookie: admin.cookie } },
      { WRITE_RATE_LIMITER: limiter },
    );
    expect(res.status).toBe(429);
    expect(keys).toEqual([`user:${admin.user.id}`]);
  });

  test("別のユーザーは別枠で数える", async () => {
    const a = await login();
    const b = await login();
    const { limiter } = fakeLimiter(1);
    expect((await write(a.cookie, { WRITE_RATE_LIMITER: limiter })).status).toBe(404);
    expect((await write(a.cookie, { WRITE_RATE_LIMITER: limiter })).status).toBe(429);
    expect((await write(b.cookie, { WRITE_RATE_LIMITER: limiter })).status).toBe(404);
  });

  test("バインディングが無ければ制限しない", async () => {
    const member = await loginAsMember();
    for (let i = 0; i < 31; i++) {
      expect((await write(member.cookie, {})).status).toBe(404);
    }
  });

  test("上限に達していても、ログアウトと全端末ログアウトはでき、数えない", async () => {
    const { limiter, keys } = fakeLimiter(0);
    const a = await loginAsMember();
    const logout = await send(
      "/api/auth/logout",
      { method: "POST", headers: { Cookie: a.cookie } },
      { WRITE_RATE_LIMITER: limiter },
    );
    expect(logout.status).toBe(200);

    const b = await loginAsMember();
    const logoutAll = await send(
      "/api/auth/logout-all",
      { method: "POST", headers: { Cookie: b.cookie } },
      { WRITE_RATE_LIMITER: limiter },
    );
    expect(logoutAll.status).toBe(200);
    expect(keys).toEqual([]);
    // セッションが消え、もう使えない
    expect((await write(b.cookie, {})).status).toBe(401);
  });

  test("ほかのサイトからの書き込み（bad_origin の 403）は数えない", async () => {
    const member = await loginAsMember();
    const { limiter, keys } = fakeLimiter(0);
    const res = await send(
      "/api/tasks/no-such-task/participation",
      { method: "POST", headers: { Cookie: member.cookie, Origin: "https://evil.example" } },
      { WRITE_RATE_LIMITER: limiter },
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ ok: false, error: "bad_origin" });
    expect(keys).toEqual([]);
  });

  test("limit() が例外を投げたら、ログに残して通す", async () => {
    const member = await loginAsMember();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: RateLimit = {
      limit: async () => {
        throw new Error("rate limiter is down");
      },
    };
    expect((await write(member.cookie, { WRITE_RATE_LIMITER: broken })).status).toBe(404);
    expect(errors).toHaveBeenCalledWith(
      "レート制限の判定に失敗しました。制限せずに通します:",
      "Error",
    );
  });
});

describe("ログインの開始と GitHub からの戻りのレート制限（IP ごと）", () => {
  const open = (path: string, ip: string | null, limiter: RateLimit) =>
    send(
      path,
      { headers: ip ? { "CF-Connecting-IP": ip } : {} },
      {
        AUTH_RATE_LIMITER: limiter,
      },
    );

  test.each(["/api/auth/login", "/api/auth/callback"])(
    "%s は IP ごとに数え、超えたら /login?login_error=rate_limited へ戻す",
    async (path) => {
      const scope = path.endsWith("/login") ? "login" : "callback";
      const { limiter, keys } = fakeLimiter(1);
      const first = await open(path, "203.0.113.1", limiter);
      expect(first.status).toBe(302);
      expect(first.headers.get("Location")).not.toBe("/login?login_error=rate_limited");

      const second = await open(path, "203.0.113.1", limiter);
      expect(second.status).toBe(302);
      expect(second.headers.get("Location")).toBe("/login?login_error=rate_limited");
      expect(keys).toEqual([`${scope}:ip:203.0.113.1`, `${scope}:ip:203.0.113.1`]);

      // 別の IP は別枠
      const other = await open(path, "203.0.113.2", limiter);
      expect(other.headers.get("Location")).not.toBe("/login?login_error=rate_limited");
    },
  );

  test("CF-Connecting-IP が無ければ、素通しにせず固定のキーでまとめて数える", async () => {
    const { limiter, keys } = fakeLimiter(0);
    const res = await open("/api/auth/login", null, limiter);
    expect(res.headers.get("Location")).toBe("/login?login_error=rate_limited");
    expect(keys).toEqual(["login:ip:unknown"]);
  });

  test("開始と戻りは別々に数える（片方を使い切っても、もう片方は通る）", async () => {
    const { limiter, keys } = fakeLimiter(1);
    await open("/api/auth/login", "203.0.113.3", limiter);
    const login = await open("/api/auth/login", "203.0.113.3", limiter);
    expect(login.headers.get("Location")).toBe("/login?login_error=rate_limited");

    const callback = await open("/api/auth/callback", "203.0.113.3", limiter);
    expect(callback.headers.get("Location")).not.toBe("/login?login_error=rate_limited");
    expect(keys).toEqual([
      "login:ip:203.0.113.3",
      "login:ip:203.0.113.3",
      "callback:ip:203.0.113.3",
    ]);
  });

  test("戻りを止めたときは、ログインの途中の Cookie（oauth_tx・oauth_next）を消してから戻す", async () => {
    const { limiter } = fakeLimiter(0);
    const res = await send(
      "/api/auth/callback?code=c&state=s",
      {
        headers: {
          "CF-Connecting-IP": "203.0.113.4",
          Cookie: "oauth_tx=s.verifier; oauth_next=%2Ftasks",
        },
      },
      { AUTH_RATE_LIMITER: limiter },
    );
    expect(res.headers.get("Location")).toBe("/login?login_error=rate_limited");
    const cookies = res.headers.getSetCookie();
    for (const name of ["oauth_tx", "oauth_next"]) {
      const cookie = cookies.find((v) => v.startsWith(`${name}=`));
      expect(cookie).toContain("Max-Age=0");
      expect(cookie).toContain("Path=/api/auth");
    }
  });

  test("そのほかの GET（/api/auth/me）は数えない", async () => {
    const { limiter, keys } = fakeLimiter(0);
    const res = await open("/api/auth/me", "203.0.113.1", limiter);
    expect(res.status).toBe(200);
    expect(keys).toEqual([]);
  });

  test("ログイン中の人の書き込みの枠とは別に数える（ログインの開始は書き込みの制限に数えない）", async () => {
    const member = await loginAsMember();
    const write = fakeLimiter(0);
    const res = await send(
      "/api/auth/login",
      { headers: { Cookie: member.cookie, "CF-Connecting-IP": "203.0.113.1" } },
      { WRITE_RATE_LIMITER: write.limiter },
    );
    expect(res.status).toBe(302);
    expect(write.keys).toEqual([]);
  });

  test("バインディングが無ければ制限しない", async () => {
    for (let i = 0; i < 31; i++) {
      const res = await send(
        "/api/auth/login",
        { headers: { "CF-Connecting-IP": "203.0.113.9" } },
        {},
      );
      expect(res.headers.get("Location")).not.toBe("/login?login_error=rate_limited");
    }
  });

  test("limit() が例外を投げたら、ログに残して通す", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: RateLimit = {
      limit: async () => {
        throw new Error("rate limiter is down");
      },
    };
    const res = await open("/api/auth/login", "203.0.113.1", broken);
    expect(res.headers.get("Location")).not.toBe("/login?login_error=rate_limited");
    expect(errors).toHaveBeenCalled();
  });
});

describe("wrangler.jsonc の設定", () => {
  /** コメントと末尾のカンマを除いて読む（このファイルの書き方の範囲で足りる簡単な読み方） */
  const config = JSON.parse(
    wranglerConfig
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n")
      .replace(/,(\s*[}\]])/g, "$1"),
  ) as {
    ratelimits: { name: string; namespace_id: string; simple: { limit: number; period: number } }[];
  };

  test("ratelimits の name が、コードで使うバインディングの名前と一致する（ずれると本番で黙って素通しになる）", () => {
    expect(config.ratelimits.map((r) => r.name).sort()).toEqual(
      [AUTH_RATE_LIMITER, WRITE_RATE_LIMITER].sort(),
    );
  });

  test("上限はどちらも 60 秒 30 回で、namespace_id は重ならない整数", () => {
    for (const r of config.ratelimits) {
      expect(r.simple).toEqual({ limit: 30, period: RATE_LIMIT_RETRY_AFTER_SECONDS });
      expect(r.namespace_id).toMatch(/^\d+$/);
    }
    expect(new Set(config.ratelimits.map((r) => r.namespace_id)).size).toBe(
      config.ratelimits.length,
    );
  });
});
