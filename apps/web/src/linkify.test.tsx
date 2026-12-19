import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { linkify } from "./linkify";

// お知らせの本文の URL のリンク化（#61）

function renderText(text: string) {
  return render(<p>{linkify(text)}</p>);
}

test("https:// の URL だけを、新しいタブで開くリンクにする", () => {
  renderText("詳しくは https://example.com/a?b=1#c を見てください");
  const link = screen.getByRole("link", {
    name: "https://example.com/a?b=1#c（新しいタブで開きます）",
  });
  expect(link.getAttribute("href")).toBe("https://example.com/a?b=1#c");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.getAttribute("rel")).toBe("noopener noreferrer");
});

test("URL のうしろの日本語や句読点は、リンクに含めない", () => {
  const { container } = renderText(
    "申し込みはhttps://example.com/form。締め切りは明日です（https://example.com/x）",
  );
  const links = screen.getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual([
    "https://example.com/form",
    "https://example.com/x",
  ]);
  // リンク以外の文字は、そのまま残る
  expect(container.textContent).toBe(
    "申し込みはhttps://example.com/form（新しいタブで開きます）。締め切りは明日です（https://example.com/x（新しいタブで開きます））",
  );
});

test("文の終わりの . や ) は、URL に含めない", () => {
  renderText("See https://example.com/path. Or (https://example.com/q).");
  expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
    "https://example.com/path",
    "https://example.com/q",
  ]);
});

test.each([
  ["http://example.com"],
  ["javascript:alert(1)"],
  ["data:text/html,<script>alert(1)</script>"],
  ["https://"],
  ["<b>太字</b>"],
])("%s はリンクにせず、HTML としても解釈しない", (text) => {
  const { container } = renderText(text);
  expect(screen.queryByRole("link")).toBeNull();
  expect(container.textContent).toBe(text);
});

test("改行はそのまま残す", () => {
  const { container } = renderText("1 行目\nhttps://example.com\n3 行目");
  expect(container.textContent).toBe("1 行目\nhttps://example.com（新しいタブで開きます）\n3 行目");
});

test.each([
  ["https://en.wikipedia.org/wiki/Foo_(bar)", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ["(https://en.wikipedia.org/wiki/Foo_(bar))", "https://en.wikipedia.org/wiki/Foo_(bar)"],
  ["https://example.com/foo_(bar).", "https://example.com/foo_(bar)"],
  ["[https://example.com/a[1]]", "https://example.com/a[1]"],
  ["https://example.com/x)", "https://example.com/x"],
  ['https://example.com/x"', "https://example.com/x"],
])("かっこは対応を数え、余分な閉じかっこだけを削る: %s", (text, href) => {
  renderText(text);
  expect(screen.getByRole("link").getAttribute("href")).toBe(href);
});
