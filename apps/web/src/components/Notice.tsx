import type { ReactNode } from "react";

// 操作の結果や注意を伝える囲み。色だけに頼らず、必ず見出しの言葉でも種類を伝える。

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
}: {
  kind: Kind;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div
      role={kind === "error" ? "alert" : "status"}
      className={`w-full rounded-2xl px-5 py-4 ring-1 ring-inset ${styles[kind].box}`}
    >
      <p className={`font-bold ${styles[kind].title}`}>{title}</p>
      {children && <div className="mt-1 text-ink">{children}</div>}
    </div>
  );
}
