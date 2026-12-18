import { afterEach, describe, expect, test, vi } from "vitest";
import { app } from "../src/index";
import { MAX_BODY_BYTES } from "../src/body-limit";
import { loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";

// アプリ全体に掛かる決まり（ルートの有無、セキュリティヘッダーなど）

describe("確認用の /api/health", () => {
  // 雛形の確認用で、未ログインでも DB に書き込めたので消した
  test.each(["GET", "POST"])("%s は JSON の 404 になる", async (method) => {
    const res = await request("/api/health", { method });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });

  test("ログインしていても 404", async () => {
    const { cookie } = await loginAsMember();
    const res = await send("GET", "/api/health", cookie);
    expect(res.status).toBe(404);
  });
});

describe("/api のセキュリティヘッダー", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const expectSecureHeaders = (res: Response) => {
    expect(res.headers.get("Content-Security-Policy")).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    // 本番のドメインが決まるまで HSTS は付けない
    expect(res.headers.get("Strict-Transport-Security")).toBeNull();
  };

  // 成功だけでなく、断るとき・エラーのとき・リダイレクトにも付く
  const cases: [string, () => Response | Promise<Response>, number][] = [
    ["成功（200）", () => send("GET", "/api/auth/me"), 200],
    ["未ログイン（401）", () => send("GET", "/api/tasks"), 401],
    [
      "ほかのサイトからの書き込み（403）",
      () => sendJson("POST", "/api/auth/logout", {}, undefined, { Origin: "https://evil.example" }),
      403,
    ],
    ["知らないパス（404）", () => send("GET", "/api/unknown"), 404],
    [
      "本文が大きすぎる（413）",
      async () => {
        const { cookie } = await loginAsAdmin();
        return sendJson("POST", "/api/admin/tasks", { title: "a".repeat(MAX_BODY_BYTES) }, cookie);
      },
      413,
    ],
    [
      "壊れた JSON（HTTPException を通る 400）",
      async () => {
        const { cookie } = await loginAsAdmin();
        return request("/api/admin/tasks", {
          method: "POST",
          headers: {
            Cookie: cookie,
            "Content-Type": "application/json",
            Origin: "http://localhost",
          },
          body: "{",
        });
      },
      400,
    ],
    ["ログインの開始（リダイレクト）", () => send("GET", "/api/auth/login"), 302],
  ];
  test.each(cases)("%s", async (_label, call, status) => {
    const res = await call();
    expect(res.status).toBe(status);
    expectSecureHeaders(res);
  });

  test("サーバーのエラー（500）にも付く", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // D1 を渡さずに、DB を読む API を呼んで落とす
    const res = await app.request("/api/tasks", { headers: { Cookie: "session=x" } }, {});
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false, error: "internal_server_error" });
    expectSecureHeaders(res);
  });
});
