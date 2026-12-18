import { describe, expect, test } from "vitest";
import { loginAsMember, request, send } from "./helpers";

// アプリ全体に掛かる決まり（ルートの有無など）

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
