import type { ReactNode } from "react";
import { textLinkClass } from "./components/TextLink";

// お知らせの本文の中の URL をリンクにする（#61）。
// 文字列を URL とそれ以外に分け、React の要素として並べる。HTML として解釈させない（dangerouslySetInnerHTML は使わない）。
// リンクにするのは https:// で始まるものだけ。http:// や javascript: などは、ただの文字のまま出す。

/**
 * URL として拾う範囲。https:// のあとに、URL に使える ASCII の文字が続くところまで。
 * 日本語・空白・全角の記号・< > " などが来たら、そこで終わる（「https://example.com。」の「。」を含めない）
 */
const URL_PATTERN = /https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+/g;

/** URL の終わりに付いていても、文の区切りとみなして URL に含めない記号 */
const TRAILING_PUNCTUATION = ".,:;!?'\"";

/** 閉じかっこと、対応する開きかっこ */
const BRACKETS: Record<string, string> = { ")": "(", "]": "[" };

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/**
 * 拾った文字列の末尾から、URL に含めない文字を削る。
 * 文の区切りの記号は削る。閉じかっこは、対応する開きかっこが URL の中にない余分なものだけを削る
 * （「（https://example.com/x）」の「）」は全角なので拾わず、「(https://example.com/x)」の「)」は削り、
 * 「https://example.com/foo_(bar)」の「)」は残す）
 */
function trimTrailing(candidate: string): string {
  let url = candidate;
  for (;;) {
    const last = url.at(-1);
    if (last === undefined) return url;
    if (TRAILING_PUNCTUATION.includes(last)) {
      url = url.slice(0, -1);
      continue;
    }
    const open = BRACKETS[last];
    if (open !== undefined && countOf(url, last) > countOf(url, open)) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
}

/** 拾った文字列から、リンク先にする URL を決める。https の URL として読めなければ null（文字のまま出す） */
function toHref(candidate: string): string | null {
  try {
    const url = new URL(candidate);
    return url.protocol === "https:" && url.hostname !== "" ? candidate : null;
  } catch {
    return null;
  }
}

/**
 * 本文を、URL のリンクとそれ以外の文字列に分けて返す。改行はそのまま残すので、親に whitespace-pre-wrap を付ける。
 * リンクは新しいタブで開き、開いた先からこのページを操作されないよう rel="noopener noreferrer" を付ける
 */
export function linkify(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const start = match.index;
    const url = trimTrailing(match[0]);
    const href = toHref(url);
    if (href === null) continue;
    if (start > last) nodes.push(text.slice(last, start));
    nodes.push(
      <a
        key={start}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={`break-all ${textLinkClass}`}
      >
        {url}
        <span className="sr-only">（新しいタブで開きます）</span>
      </a>,
    );
    last = start + url.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
