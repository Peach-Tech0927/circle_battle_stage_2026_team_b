import { describe, expect, test } from "vitest";
import { LOGIN_NEXT_MAX, loginPagePath, loginStartPath, safeNextPath } from "./index";

// ログインのあとに戻る先の検証。外のサイトへ飛ばせる値（オープンリダイレクト）を必ず断る

// このパッケージの lib には URL の型がないので、使う部分だけ書く（login-next.ts と同じ理由）
declare const URL: new (input: string, base: string) => { origin: string };

const SITE = "https://app.example";

/** 通った値が、どのサイトを基準にしても同じサイトの中を指すか */
function staysOnSite(path: string) {
  return new URL(path, SITE).origin === SITE;
}

describe("safeNextPath", () => {
  test.each([
    ["/tasks/abc?x=1#y", "/tasks/abc?x=1#y"],
    ["/", "/"],
    ["/me", "/me"],
    ["/admin/tasks/abc/participants", "/admin/tasks/abc/participants"],
    ["/ranking?period=total", "/ranking?period=total"],
    // 解析し直した形を返す（. の区切りを畳み、日本語はエンコードする）
    ["/tasks/./abc", "/tasks/abc"],
    ["/tasks/../me", "/me"],
    ["/users/あ", "/users/%E3%81%82"],
  ])("%j は通り、%j を返す", (input, expected) => {
    const result = safeNextPath(input);
    expect(result).toBe(expected);
    expect(staysOnSite(result ?? "")).toBe(true);
  });

  test.each([
    // 外のサイト
    ["//evil.com"],
    ["https://evil.com"],
    ["http://evil.com/"],
    ["javascript:alert(1)"],
    ["evil.com"],
    // 解析すると // で始まる
    ["/.//evil.com"],
    ["/./../evil.com/..//x"],
    // タブや改行は URL の解析で消えて //evil.com になるので、解析の前に断る
    ["/\t/evil.com"],
    ["/\n/evil.com"],
    ["/ /evil.com"],
    // バックスラッシュはブラウザが / として読む
    ["/\\evil.com"],
    ["/\\/evil.com"],
    // エンコードした // や \ も、デコードされたときに外を指さないよう断る
    ["/%2F%2Fevil.com"],
    ["/%2f/evil.com"],
    ["/%5Cevil.com"],
    // API とログインページ自身
    ["/api/auth/login"],
    ["/api/auth/callback?code=x"],
    ["/api"],
    ["/%61pi/auth/login"],
    ["/login"],
    ["/login?next=/me"],
    ["/login/"],
    // 壊れたエンコード
    ["/%E3"],
    // 制御文字・全角空白
    ["/tasks\u0000"],
    ["/tasks\u007f"],
    ["/tasks\u3000x"],
    // 空
    [""],
  ])("%j は断る", (input) => {
    expect(safeNextPath(input)).toBeNull();
  });

  test("文字列でなければ断る", () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath(undefined)).toBeNull();
    expect(safeNextPath(["/me"])).toBeNull();
    expect(safeNextPath({ toString: () => "/me" })).toBeNull();
  });

  test(`${LOGIN_NEXT_MAX} 文字までは通り、それより長いと断る`, () => {
    const atMax = `/${"a".repeat(LOGIN_NEXT_MAX - 1)}`;
    expect(safeNextPath(atMax)).toBe(atMax);
    expect(safeNextPath(`${atMax}a`)).toBeNull();
  });

  test("日本語などをエンコードして 512 文字を超えるなら断る（入力は 512 文字以内でも）", () => {
    // 「あ」は 1 文字だが、エンコードすると %E3%81%82 の 9 文字になる
    const input = `/?q=${"あ".repeat(100)}`;
    expect(input.length).toBeLessThanOrEqual(LOGIN_NEXT_MAX);
    expect(safeNextPath(input)).toBeNull();
  });

  test.each([
    "/tasks/abc?x=1#y",
    "/tasks/./abc",
    "/users/あ?q=日本語の検索#見出し",
    "/?q=" + "あ".repeat(56),
    "/?q=" + "あ".repeat(57),
    "/a/../b?c=%E3%81%82",
  ])("何度通しても同じ値になる（%j）", (input) => {
    const once = safeNextPath(input);
    expect(safeNextPath(once)).toBe(once);
  });

  test("通った値はどれも同じサイトの中を指す", () => {
    const inputs = ["/tasks/abc?x=1#y", "/a/../b", "/#//evil.com", "/?u=//evil.com", "/@evil.com"];
    for (const input of inputs) {
      const result = safeNextPath(input);
      expect(result, input).not.toBeNull();
      expect(staysOnSite(result ?? ""), input).toBe(true);
    }
  });
});

describe("loginPagePath・loginStartPath", () => {
  test("戻り先があれば next に載せる", () => {
    expect(loginPagePath("/tasks/abc?x=1#y")).toBe("/login?next=%2Ftasks%2Fabc%3Fx%3D1%23y");
    expect(loginStartPath("/tasks/abc?x=1#y")).toBe(
      "/api/auth/login?next=%2Ftasks%2Fabc%3Fx%3D1%23y",
    );
  });

  test("ホームか、使えない値なら next を付けない", () => {
    for (const next of ["/", "//evil.com", "/login", null, undefined]) {
      expect(loginPagePath(next)).toBe("/login");
      expect(loginStartPath(next)).toBe("/api/auth/login");
    }
  });
});
