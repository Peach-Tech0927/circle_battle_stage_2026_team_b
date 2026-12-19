import { render, screen } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import { Markdown } from "./Markdown";

// 提出した内容の Markdown の表示（#75）。生の HTML を要素にしないこと、<img> を出さないこと、
// http・https の絶対 URL だけをリンクにすることを、react-markdown の実際の動きで確かめる

function show(markdown: string) {
  const { container } = render(<Markdown>{markdown}</Markdown>);
  return container;
}

describe("使える書式", () => {
  test("見出しはカードの中の段階（h3 から）にし、箇条書き・強調・引用・コード・区切りの線を出す", () => {
    const container = show(
      "# 大見出し\n\n## 中見出し\n\n### 小見出し\n\n#### もっと小さい\n\n- 1\n- 2\n\n1. 一\n2. 二\n\n**強調** と *斜体*\n\n> 引用\n\n`code`\n\n```\nブロック\n```\n\n---",
    );
    expect(screen.getByRole("heading", { level: 3, name: "大見出し" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: "中見出し" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 4, name: "小見出し" })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 5, name: "もっと小さい" })).toBeTruthy();
    expect(container.querySelector("h1, h2")).toBeNull();
    expect(container.querySelectorAll("ul li")).toHaveLength(2);
    expect(container.querySelectorAll("ol li")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("強調");
    expect(container.querySelector("em")?.textContent).toBe("斜体");
    expect(container.querySelector("blockquote")?.textContent).toContain("引用");
    expect(container.querySelector("pre")?.textContent).toContain("ブロック");
    expect(container.querySelector("hr")).not.toBeNull();
  });

  test("表・打ち消し線・チェックリスト・URL の自動リンクは使えない（文字のまま）", () => {
    const container = show(
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n~~消す~~\n\n- [ ] やること\n\nhttps://example.com",
    );
    expect(container.querySelector("table, del, input, a")).toBeNull();
    expect(container.textContent).toContain("~~消す~~");
    expect(container.textContent).toContain("[ ] やること");
    expect(container.textContent).toContain("https://example.com");
  });
});

describe("生の HTML", () => {
  test.each([
    ["<script>", "<script>alert(1)</script>"],
    ["<img onerror>", 'a <img src="x" onerror="alert(1)"> b'],
    ["<b>", "<b>太字</b>"],
    ["<a href>", '<a href="https://example.com">リンク</a>'],
  ])("%s は要素にせず、文字のまま出す", (_, markdown) => {
    const container = show(markdown);
    expect(container.querySelector("script, img, b, a")).toBeNull();
    expect(container.textContent).toContain(markdown);
  });
});

describe("リンク", () => {
  test.each([
    ["https", "https://example.com/a"],
    ["http", "http://example.com/a"],
  ])("%s の絶対 URL は、新しいタブで開くリンクにする", (_, url) => {
    show(`[資料](${url})`);
    const link = screen.getByRole("link", { name: /資料/ });
    expect(link.getAttribute("href")).toBe(url);
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(link.textContent).toContain("（新しいタブで開きます）");
  });

  test("<https://…> の形もリンクにする", () => {
    show("<https://example.com>");
    expect(screen.getByRole("link").getAttribute("href")).toBe("https://example.com");
  });

  test.each([
    ["javascript:", "[押して](javascript:alert(1))"],
    ["大文字の JavaScript:", "[押して](JavaScript:alert(1))"],
    ["実体参照で書いた javascript:", "[押して](&#106;avascript:alert(1))"],
    ["<javascript:…> の形", "<javascript:alert(1)>"],
    ["参照形式の javascript:", "[押して][x]\n\n[x]: javascript:alert(1)"],
    ["data:", "[押して](data:text/html,hi)"],
    ["mailto:", "[押して](mailto:a@example.com)"],
    ["相対 URL", "[押して](/admin)"],
    ["//host", "[押して](//evil.example.com)"],
  ])("%s はリンクにせず、文字だけを残す", (_, markdown) => {
    const container = show(markdown);
    expect(container.querySelector("a")).toBeNull();
    expect(container.textContent?.length).toBeGreaterThan(0);
  });
});

describe("画像", () => {
  test("http・https の画像は表示せず、代替テキストのリンクにする", () => {
    const container = show("![図](https://example.com/a.png)");
    expect(container.querySelector("img")).toBeNull();
    const link = screen.getByRole("link", { name: /図/ });
    expect(link.getAttribute("href")).toBe("https://example.com/a.png");
  });

  test("代替テキストがなければ、URL を文字にしたリンクにする", () => {
    show("![](https://example.com/a.png)");
    expect(screen.getByRole("link").textContent).toContain("https://example.com/a.png");
  });

  test.each([
    ["javascript:", "![図](javascript:alert(1))"],
    ["data:", "![図](data:image/png;base64,AAAA)"],
    ["相対 URL", "![図](/a.png)"],
  ])("%s の画像はリンクにせず、代替テキストだけを文字で出す", (_, markdown) => {
    const container = show(markdown);
    expect(container.querySelector("img, a")).toBeNull();
    expect(container.textContent).toBe("図");
  });

  test("リンクの中の画像は、リンクを入れ子にせず、代替テキストを文字にしたリンクにする", () => {
    const container = show("[![図](https://e.com/c.png)](https://e.com/page)");
    expect(container.querySelectorAll("a")).toHaveLength(1);
    expect(screen.getByRole("link", { name: /図/ }).getAttribute("href")).toBe(
      "https://e.com/page",
    );
  });

  test("どの入力でも <img> は出さない", () => {
    const container = show(
      "![a](https://e.com/a.png) ![b](http://e.com/b.png) <img src=x> [![c](https://e.com/c.png)](https://e.com)",
    );
    expect(container.querySelector("img")).toBeNull();
  });
});
