import type { ReactNode } from "react";

// 操作の結果や注意を伝える囲み。色だけに頼らず、必ず見出しの言葉でも種類を伝える。
// ふだんは live region（エラーは role="alert"、それ以外は role="status"）にし、差し込んだときに読み上げさせる。
// フォーカスを移して読ませる囲み（ActionResult など）の中では live={false} にし、通知とフォーカスの両方で二重に読まれないようにする。
// その囲みが見出しと本文を名前・説明として指せるよう、titleId・bodyId を付けられる。

type Kind = "error" | "success" | "info";

const styles: Record<Kind, { box: string; title: string }> = {
  error: { box: "bg-red-50 ring-red-200", title: "text-red-700" },
  success: { box: "bg-mint-100 ring-mint-300/40", title: "text-mint-700" },
  info: { box: "bg-pink-50 ring-pink-200", title: "text-pink-800" },
};

export function Notice({
  kind,
  title,
  children,
  live = true,
  titleId,
  bodyId,
}: {
  kind: Kind;
  title: string;
  children?: ReactNode;
  /** live region にするか。false なら role を付けない */
  live?: boolean;
  /** 見出しの要素の id */
  titleId?: string;
  /** 本文の要素の id。本文がなければ付かない */
  bodyId?: string;
}) {
  return (
    <div
      role={live ? (kind === "error" ? "alert" : "status") : undefined}
      className={`w-full rounded-2xl px-5 py-4 ring-1 ring-inset ${styles[kind].box}`}
    >
      <p id={titleId} className={`font-bold ${styles[kind].title}`}>
        {title}
      </p>
      {children && (
        <div id={bodyId} className="mt-1 text-ink">
          {children}
        </div>
      )}
    </div>
  );
}
