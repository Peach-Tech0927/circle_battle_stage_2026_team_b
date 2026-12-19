import { lazy, Suspense } from "react";
import { Loading } from "./LoadState";

// Markdown の表示（react-markdown とその依存）は、サイトで提出するタスクの画面でしか使わないのに大きい（ビルド後で 120 kB ほど）。
// 最初に読み込む JS に含めないよう、使う画面で初めて別のチャンクとして読み込む。
// 読み込み中は、ほかの読み込みと同じ丸と文を、内容の囲みの中に小さく出す（囲みの大きさが大きく変わらないように）
const Markdown = lazy(() => import("./Markdown").then((module) => ({ default: module.Markdown })));

export function LazyMarkdown({ children }: { children: string }) {
  return (
    <Suspense fallback={<Loading label="内容を読み込み中…" />}>
      <Markdown>{children}</Markdown>
    </Suspense>
  );
}
