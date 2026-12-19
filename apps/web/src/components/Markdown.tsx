import type { ReactNode } from "react";
import ReactMarkdown, { type Components, type ExtraProps } from "react-markdown";
import { textLinkClass } from "./TextLink";

// サイトで提出した内容（#75）を Markdown として表示する。react-markdown だけを使い、remark-gfm は足さない
// （表・打ち消し線・チェックリスト・URL の自動リンクは使えない）。
// react-markdown は生の HTML を要素にせず文字のまま出し、dangerouslySetInnerHTML も使わない（src/components/Markdown.test.tsx で確かめている）。
// そのうえで、リンクと画像は自前の描画で、絶対 URL の http:・https: だけをリンクにする。
// react-markdown の既定の URL の扱いは javascript: などを空の href にするだけで <a> 自体は残し、
// 相対 URL・//host・mailto: は通すので、それには任せない。

/**
 * 描画してよい要素。一覧にない要素は、中身だけを残す（unwrapDisallowed）。
 * img を入れるのは、下の img の描画（リンクか文字に置き換える）まで届かせるため。<img> そのものは出さない
 */
const ALLOWED_ELEMENTS = [
  "p",
  "br",
  "strong",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "code",
  "pre",
  "hr",
  "a",
  "img",
];

/** リンクにしてよい URL か。絶対 URL で、スキームが http: か https: のものだけ（相対 URL・//host・mailto: などは文字のまま出す） */
function safeHref(href: unknown): string | null {
  if (typeof href !== "string" || href === "") return null;
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? href : null;
  } catch {
    return null;
  }
}

/** 外へのリンク。お知らせの本文の URL（linkify.tsx）と同じく、新しいタブで開き、開いた先からこのページを操作させない */
function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={`break-all ${textLinkClass}`}
    >
      {children}
      <span className="sr-only">（新しいタブで開きます）</span>
    </a>
  );
}

const headingClass = "font-black text-ink";

type HastNode = NonNullable<ExtraProps["node"]>["children"][number];

/** 要素の中の文字。画像は代替テキストにする。リンクの中に画像がある（[![図](…)](…)）ときに、リンクを入れ子にしないために使う */
function plainText(nodes: readonly HastNode[]): string {
  return nodes
    .map((child) => {
      if (child.type === "text") return child.value;
      if (child.type !== "element") return "";
      if (child.tagName === "img")
        return typeof child.properties.alt === "string" ? child.properties.alt : "";
      return plainText(child.children);
    })
    .join("");
}

/**
 * 要素ごとの描画。テーマの色だけを使う。
 * 見出しは、カード（h2）の中に置くので、ページの見出しの階層を崩さないよう h3 から始める（# と ## は h3、### は h4、それより深いものは h5）
 */
const components: Components = {
  h1: ({ children }) => <h3 className={`text-lg ${headingClass}`}>{children}</h3>,
  h2: ({ children }) => <h3 className={`text-lg ${headingClass}`}>{children}</h3>,
  h3: ({ children }) => <h4 className={`text-base ${headingClass}`}>{children}</h4>,
  h4: ({ children }) => <h5 className={`text-base ${headingClass}`}>{children}</h5>,
  h5: ({ children }) => <h5 className={`text-base ${headingClass}`}>{children}</h5>,
  h6: ({ children }) => <h5 className={`text-base ${headingClass}`}>{children}</h5>,
  p: ({ children }) => <p className="leading-relaxed">{children}</p>,
  ul: ({ children }) => <ul className="flex list-disc flex-col gap-1 pl-6">{children}</ul>,
  ol: ({ children }) => <ol className="flex list-decimal flex-col gap-1 pl-6">{children}</ol>,
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-2 border-l-4 border-sand-200 pl-4 text-ink-muted">
      {children}
    </blockquote>
  ),
  pre: ({ children }) => (
    <pre className="rounded-2xl bg-sand-50 px-4 py-3 text-sm break-all whitespace-pre-wrap">
      {children}
    </pre>
  ),
  code: ({ children }) => <code className="rounded-sm bg-sand-50 px-1">{children}</code>,
  hr: () => <hr className="border-sand-200" />,
  a: ({ node, href, children }) => {
    const safe = safeHref(href);
    // 中に画像があると、画像の描画もリンクになって <a> が入れ子になるので、そのときは中身を文字にする
    const content = node?.children.some((c) => c.type === "element" && c.tagName === "img")
      ? plainText(node.children)
      : children;
    // リンクにしない URL は、リンクの文字だけを残す
    return safe ? <ExternalLink href={safe}>{content}</ExternalLink> : <>{content}</>;
  },
  // 画像は表示せず、必ずリンクか文字に置き換える（外の画像を読み込ませない）。
  // 文字は代替テキスト、なければ URL。リンクにしない URL なら、代替テキストだけを文字で出す
  img: ({ src, alt }) => {
    const safe = safeHref(src);
    const label = alt ? alt : (safe ?? "");
    return safe ? <ExternalLink href={safe}>{label}</ExternalLink> : <>{label}</>;
  },
};

/** 提出した内容の表示。長い語や URL で横にはみ出さないよう、break-all を付ける */
export function Markdown({ children }: { children: string }) {
  return (
    <div className="flex w-full min-w-0 flex-col gap-3 break-all">
      <ReactMarkdown allowedElements={ALLOWED_ELEMENTS} unwrapDisallowed components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
