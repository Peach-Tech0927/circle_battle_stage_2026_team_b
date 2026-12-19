// 画面の文字を、目で見える文字と、読み上げで読まれる文に分けて取り出す道具。
// ポイントは見える文字（「30pt」）を aria-hidden にし、読み上げ用の文（「30ポイント」）を sr-only で隣に置くので、
// textContent では両方がつながって出る（「30pt30ポイント」）。見え方と読まれ方を、別々に確かめるために使う。
// jsdom はスタイルを計算しないので、sr-only のクラスで「見えない」と判断する。

function collect(node: Node, skip: (el: Element) => boolean): string {
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  if (node instanceof Element && skip(node)) return "";
  return Array.from(node.childNodes)
    .map((child) => collect(child, skip))
    .join("");
}

/** 目で見える文字。sr-only（読み上げ用にだけ置いた文）を除く */
export function visibleText(el: Element | null | undefined): string {
  if (!el) return "";
  return collect(el, (e) => e.classList.contains("sr-only"));
}

/** 読み上げで読まれる文。aria-hidden="true" の中を除く */
export function spokenText(el: Element | null | undefined): string {
  if (!el) return "";
  return collect(el, (e) => e.getAttribute("aria-hidden") === "true");
}
