import { afterEach, describe, expect, test, vi } from "vitest";
import {
  DISCORD_CONTENT_LIMIT,
  adminReviewRequestedMessage,
  announcementPublishedMessage,
  displayName,
  isDiscordWebhookUrl,
  memberApprovedMessage,
  notifyAdminReviewRequested,
  notifyAnnouncementPublished,
  notifyMemberApproved,
  notifyTaskPublished,
  postToDiscord,
  runAfterResponse,
  sanitizeForDiscord,
  taskPublishedMessage,
} from "../src/discord/notify";

// Discord の Webhook への通知（src/discord/notify.ts）。本物の Discord には送らない。
// fetch は引数で偽物を渡すか、globalThis.fetch を vi.spyOn で差し替える。
// 下の URL は形だけの偽物（ID とトークンは本物と似ない値にしてある）

const TOKEN = "test-token-not-real";
const WEBHOOK = `https://discord.com/api/webhooks/0/${TOKEN}`;
const ZWSP = "\u200B";

/** 見た目で確かめるため、幅のない空白とエスケープの `\` を取り除く */
const visible = (s: string) => s.replaceAll(ZWSP, "").replace(/\\(.)/g, "$1");

type Call = { url: string; init: RequestInit };

/** 呼ばれた引数を記録し、指定の応答を返す偽の fetch */
function fakeFetch(
  respond: () => Promise<Response> = async () => new Response(null, { status: 204 }),
) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return respond();
  });
  return { fn, calls };
}

const bodyOf = (call: Call | undefined) =>
  JSON.parse(String(call?.init.body)) as { content: string; allowed_mentions: { parse: string[] } };

/** console のどのメソッドの引数にも、URL とトークンが含まれないことを確かめるための記録 */
function captureConsole() {
  const logged: unknown[] = [];
  for (const method of ["error", "warn", "log", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logged.push(...args);
    });
  }
  const text = () =>
    logged
      .map((arg) =>
        arg instanceof Error
          ? `${arg.message} ${arg.stack ?? ""} ${String(arg.cause)}`
          : typeof arg === "string"
            ? arg
            : JSON.stringify(arg),
      )
      .join("\n");
  return { logged, text };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("文面", () => {
  test("メンバー向けは、名前・タスク名・点数が入る（#28 の文面）", () => {
    expect(memberApprovedMessage({ name: "桃太郎", taskTitle: "部室の掃除", points: 10 })).toBe(
      "桃太郎 さんが『部室の掃除』をクリアしました（+10pt）",
    );
  });

  test("運営向けは、名前・タスク名と運営画面へのリンクが入る", () => {
    expect(
      adminReviewRequestedMessage({
        name: "桃太郎",
        taskTitle: "部室の掃除",
        origin: "https://example.test",
      }),
    ).toBe(
      "桃太郎 さんが『部室の掃除』の判定を待っています\nhttps://example.test/admin/submissions",
    );
  });

  test("名前が空なら GitHub のユーザー名にする", () => {
    expect(displayName(null, "momo")).toBe("momo");
    expect(displayName("  ", "momo")).toBe("momo");
    expect(displayName("桃太郎", "momo")).toBe("桃太郎");
  });

  test("名前は画面と同じく整える（制御文字・双方向制御文字を除き、見えない文字だけならユーザー名）", () => {
    expect(displayName("\u202Eevil\u202C", "momo")).toBe("evil");
    expect(displayName(" 桃\n太郎 ", "momo")).toBe("桃太郎");
    expect(displayName("\u200b", "momo")).toBe("momo");
  });

  test("Markdown の記号はエスケープされ、見た目は元の文字のまま", () => {
    const name = "**太字** _斜体_ `code` ~~消~~ ||ネタバレ|| > 引用 [リンク](x) # 見出し";
    const message = memberApprovedMessage({ name, taskTitle: "t", points: 1 });
    // エスケープされていない記号が残っていない
    expect(message).not.toMatch(/(^|[^\\])[*_`~|>[\]()#]/);
    expect(visible(message)).toContain(name);
  });

  test("メンションの書き方は、見た目でもメンションにならない", () => {
    const message = memberApprovedMessage({
      name: "@everyone @here <@123> <@&456> <#789> <t:0>",
      taskTitle: "@everyone",
      points: 1,
    });
    expect(message).not.toContain("@everyone");
    expect(message).not.toContain("@here");
    expect(message).not.toMatch(/(^|[^\\])</);
    expect(visible(message)).toContain("@everyone @here <@123>");
  });

  test("URL や招待はリンクにならない形にする", () => {
    const message = memberApprovedMessage({
      name: "https://evil.example/a discord.gg/abc",
      taskTitle: "http://x.test",
      points: 1,
    });
    expect(message).not.toContain("https://");
    expect(message).not.toContain("http://");
    expect(message).not.toContain("discord.gg");
    expect(visible(message)).toContain("https://evil.example/a discord.gg/abc");
  });

  test("先頭の - や + は箇条書きにならないようエスケープし、途中の - はそのまま", () => {
    expect(memberApprovedMessage({ name: "-# 小さい", taskTitle: "a-b", points: 1 })).toBe(
      "\\-\\# 小さい さんが『a-b』をクリアしました（+1pt）",
    );
    expect(sanitizeForDiscord("+ 箇条書き", 100)).toBe("\\+ 箇条書き");
    expect(sanitizeForDiscord("member-1", 100)).toBe("member-1");
  });

  test("双方向の制御文字と C1 制御文字は取り除き、絵文字の ZWJ と異体字セレクタは残す", () => {
    const bidi = "\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200e\u200f\u061c";
    const c1 = "\u0080\u0085\u009f";
    expect(sanitizeForDiscord(`a${bidi}b${c1}c`, 100)).toBe("abc");
    // 家族の絵文字（ZWJ でつなぐ）と、異体字セレクタ付きのハート
    const emoji = "👨\u200d👩\u200d👧 ❤\ufe0f";
    expect(sanitizeForDiscord(emoji, 100)).toBe(emoji);
  });

  test("改行は空白になり、1 行に収まる", () => {
    const message = memberApprovedMessage({
      name: "a\n# 見出し\r\n> 引用",
      taskTitle: "t",
      points: 1,
    });
    expect(message).not.toContain("\n");
    expect(visible(message)).toContain("a # 見出し > 引用");
  });

  test("長すぎる名前とタスク名は切られ、2000 文字以内になる", () => {
    // 全部エスケープされる記号にして、エスケープで長くなる分も確かめる
    const message = memberApprovedMessage({
      name: "@:.".repeat(2000),
      taskTitle: "*_<".repeat(2000),
      points: 99999,
    });
    expect(message.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT);
    expect(message).toContain("…");
    expect(message).toMatch(/クリアしました（\+99999pt）$/);
  });

  test("切るときに絵文字の途中で切らない", () => {
    const cut = sanitizeForDiscord("🎉".repeat(300), 100);
    expect(Array.from(cut)).toHaveLength(100);
    expect(cut).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });
});

describe("URL の形", () => {
  test.each([
    "https://discord.com/api/webhooks/0/token",
    "https://discordapp.com/api/webhooks/0/token",
    "https://discord.com/api/webhooks/123456/abc_DEF-ghi?wait=true",
    "https://discord.com/api/webhooks/123456/abc?thread_id=789",
  ])("%s は受け付ける", (url) => {
    expect(isDiscordWebhookUrl(url)).toBe(true);
  });

  test.each([
    "http://discord.com/api/webhooks/0/token",
    "https://discord.com.evil.example/api/webhooks/0/token",
    "https://evil.example/https://discord.com/api/webhooks/0/token",
    "https://discord.com@evil.example/api/webhooks/0/token",
    "https://user:pass@discord.com/api/webhooks/0/token",
    "https://discord.com:8443/api/webhooks/0/token",
    "https://discord.com/api/channels/0",
    "https://discord.com/api/webhooks/0/token/github",
    "https://discord.com/api/webhooks/0/token/",
    "https://discord.com/api/webhooks/0",
    "https://discord.com/api/webhooks/abc/token",
    "https://discord.com/api/webhooks/0/tok%2Fen",
    "https://discord.com/api/webhooks/0/../../channels/0",
    "https://evil.discord.com/api/webhooks/0/token",
    "discord.com/api/webhooks/0/token",
    "not a url",
  ])("%s は受け付けない", (url) => {
    expect(isDiscordWebhookUrl(url)).toBe(false);
  });
});

describe("送信", () => {
  test.each([undefined, "", "   "])(
    "URL が未設定（%j）なら fetch を呼ばず、ログも出さない",
    async (url) => {
      const { fn } = fakeFetch();
      const { logged } = captureConsole();
      expect(await postToDiscord(url, "hello", { fetch: fn })).toBe(false);
      expect(fn).not.toHaveBeenCalled();
      expect(logged).toEqual([]);
    },
  );

  test("Discord 以外の URL なら fetch を呼ばず、ログに URL を出さない", async () => {
    const { fn } = fakeFetch();
    const { text } = captureConsole();
    const wrong = `https://evil.example/api/webhooks/0/${TOKEN}`;
    expect(await postToDiscord(wrong, "hello", { fetch: fn })).toBe(false);
    expect(fn).not.toHaveBeenCalled();
    expect(text()).not.toContain("evil.example");
    expect(text()).not.toContain(TOKEN);
  });

  test("POST で JSON を送り、allowed_mentions.parse は空配列", async () => {
    const { fn, calls } = fakeFetch();
    expect(await postToDiscord(WEBHOOK, "hello", { fetch: fn })).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
    const [call] = calls;
    expect(call?.url).toBe(WEBHOOK);
    expect(call?.init.method).toBe("POST");
    expect(new Headers(call?.init.headers).get("Content-Type")).toBe("application/json");
    expect(call?.init.signal).toBeInstanceOf(AbortSignal);
    // リダイレクトはたどらない（Workers では "error" に互換性フラグが要るので "manual"）
    expect(call?.init.redirect).toBe("manual");
    expect(bodyOf(call)).toEqual({ content: "hello", allowed_mentions: { parse: [] } });
  });

  test("前後の空白は除いて送る", async () => {
    const { fn, calls } = fakeFetch();
    await postToDiscord(`  ${WEBHOOK}\n`, "hello", { fetch: fn });
    expect(calls[0]?.url).toBe(WEBHOOK);
  });

  test("本文が上限を超えていれば 2000 文字に切って送る", async () => {
    const { fn, calls } = fakeFetch();
    await postToDiscord(WEBHOOK, "a".repeat(5000), { fetch: fn });
    expect(bodyOf(calls[0]).content).toHaveLength(DISCORD_CONTENT_LIMIT);
  });

  test("リダイレクト（3xx）が返ったら、たどらずに失敗として扱う", async () => {
    const { fn } = fakeFetch(
      async () =>
        new Response(null, { status: 307, headers: { Location: "https://evil.example/" } }),
    );
    const { text } = captureConsole();
    await expect(postToDiscord(WEBHOOK, "hello", { fetch: fn })).resolves.toBe(false);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(text()).toContain("307");
  });

  test("本文を上限で切るとき、絵文字（サロゲートペア）の途中で切らない", async () => {
    const { fn, calls } = fakeFetch();
    await postToDiscord(WEBHOOK, `${"a".repeat(1998)}🎉z`, { fetch: fn });
    const content = bodyOf(calls[0]).content;
    expect(content.length).toBeLessThanOrEqual(DISCORD_CONTENT_LIMIT);
    expect(content).toBe(`${"a".repeat(1998)}…`);
    expect(content).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
  });

  test.each([429, 500, 404])(
    "Discord が %d を返しても例外を出さず、ログに URL を出さない",
    async (status) => {
      const { fn } = fakeFetch(async () => new Response(`{"message":"${WEBHOOK}"}`, { status }));
      const { text } = captureConsole();
      await expect(postToDiscord(WEBHOOK, "hello", { fetch: fn })).resolves.toBe(false);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(text()).toContain(String(status));
      expect(text()).not.toContain("discord.com");
      expect(text()).not.toContain(TOKEN);
    },
  );

  test("fetch が URL を含む例外を投げても、外に出さず、ログに URL を出さない", async () => {
    const { fn } = fakeFetch(async () => {
      throw new TypeError(`fetch failed: ${WEBHOOK}`, { cause: new Error(WEBHOOK) });
    });
    const { text } = captureConsole();
    await expect(postToDiscord(WEBHOOK, "hello", { fetch: fn })).resolves.toBe(false);
    expect(text()).toContain("TypeError");
    expect(text()).not.toContain("discord.com");
    expect(text()).not.toContain(TOKEN);
  });

  test("文字列を投げられても外に出さない", async () => {
    const { fn } = fakeFetch(async () => {
      throw WEBHOOK;
    });
    const { text } = captureConsole();
    await expect(postToDiscord(WEBHOOK, "hello", { fetch: fn })).resolves.toBe(false);
    expect(text()).not.toContain(TOKEN);
  });

  test("応答がなければ時間で打ち切り、例外を外に出さない", async () => {
    // 中断されるまで返らない fetch。打ち切られると signal の理由で reject する
    const fn = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        }),
    );
    const { text } = captureConsole();
    await expect(postToDiscord(WEBHOOK, "hello", { fetch: fn, timeoutMs: 20 })).resolves.toBe(
      false,
    );
    expect(text()).toContain("TimeoutError");
    expect(text()).not.toContain(TOKEN);
  });

  test("fetch を渡さなければ globalThis.fetch を使う（vi.spyOn で差し替えられる）", async () => {
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(null, { status: 204 }));
    expect(await postToDiscord(WEBHOOK, "hello")).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]?.[0]).toBe(WEBHOOK);
  });

  test("メンバー向け・運営向けの関数は、文面を作って送る", async () => {
    const { fn, calls } = fakeFetch();
    await notifyMemberApproved(
      WEBHOOK,
      { name: "桃", taskTitle: "掃除", points: 5 },
      { fetch: fn },
    );
    await notifyAdminReviewRequested(
      WEBHOOK,
      { name: "桃", taskTitle: "掃除", origin: "https://example.test" },
      { fetch: fn },
    );
    expect(bodyOf(calls[0]).content).toBe("桃 さんが『掃除』をクリアしました（+5pt）");
    expect(bodyOf(calls[1]).content).toBe(
      "桃 さんが『掃除』の判定を待っています\nhttps://example.test/admin/submissions",
    );
  });
});

describe("runAfterResponse", () => {
  test("拒否される Promise を渡しても、未処理の拒否にならず、ログに中身を出さない", async () => {
    const { text } = captureConsole();
    const pending: Promise<unknown>[] = [];
    runAfterResponse(
      { executionCtx: { waitUntil: (p) => pending.push(p) } },
      Promise.reject(new Error(WEBHOOK)),
    );
    expect(pending).toHaveLength(1);
    // waitUntil に渡るのは、拒否を受け止めた Promise
    await expect(pending[0]).resolves.toBeUndefined();
    expect(text()).toContain("失敗しました");
    expect(text()).not.toContain(TOKEN);
  });

  test("executionCtx がなくても例外にならず、拒否も受け止める", async () => {
    const { logged } = captureConsole();
    const c = {
      get executionCtx(): { waitUntil(p: Promise<unknown>): void } {
        throw new Error("This context has no ExecutionContext");
      },
    };
    expect(() => runAfterResponse(c, Promise.reject(new Error("x")))).not.toThrow();
    await vi.waitFor(() => expect(logged.length).toBeGreaterThan(0));
  });
});

describe("お知らせとタスクの公開の文面（#61）", () => {
  test("お知らせは、タイトルと詳細へのリンクだけ", () => {
    expect(
      announcementPublishedMessage({
        id: "n-1",
        title: "部会のお知らせ",
        origin: "https://example.test",
      }),
    ).toBe("📢 お知らせ「部会のお知らせ」が出ました\nhttps://example.test/notifications/n-1");
  });

  test("タスクの公開は、タイトル・配点とタスクへのリンクだけ", () => {
    expect(
      taskPublishedMessage({
        id: "t-1",
        title: "部室の掃除",
        points: 30,
        origin: "https://example.test",
      }),
    ).toBe(
      "🆕 新しいタスク「部室の掃除」（30 pt）が公開されました\nhttps://example.test/tasks/t-1",
    );
  });

  test("タイトルは無害化する（メンション・Markdown・リンク）", () => {
    for (const message of [
      announcementPublishedMessage({
        id: "n",
        title: "@everyone **x** https://evil.example",
        origin: "https://example.test",
      }),
      taskPublishedMessage({
        id: "t",
        title: "@everyone **x** https://evil.example",
        points: 1,
        origin: "https://example.test",
      }),
    ]) {
      const [first] = message.split("\n");
      expect(first).not.toContain("@everyone");
      expect(first).not.toContain("https://");
      expect(first).not.toMatch(/(^|[^\\])\*/);
      expect(visible(first ?? "")).toContain("@everyone **x** https://evil.example");
    }
  });

  test("notifyAnnouncementPublished・notifyTaskPublished は、文面を Webhook に 1 回送る", async () => {
    const { fn, calls } = fakeFetch();
    await notifyAnnouncementPublished(
      WEBHOOK,
      { id: "n", title: "a", origin: "https://example.test" },
      { fetch: fn },
    );
    await notifyTaskPublished(
      WEBHOOK,
      { id: "t", title: "b", points: 5, origin: "https://example.test" },
      { fetch: fn },
    );
    expect(calls.map((call) => call.url)).toEqual([WEBHOOK, WEBHOOK]);
    expect(calls.map((call) => JSON.parse(String(call.init.body)))).toEqual([
      {
        content: "📢 お知らせ「a」が出ました\nhttps://example.test/notifications/n",
        allowed_mentions: { parse: [] },
      },
      {
        content: "🆕 新しいタスク「b」（5 pt）が公開されました\nhttps://example.test/tasks/t",
        allowed_mentions: { parse: [] },
      },
    ]);
  });
});
