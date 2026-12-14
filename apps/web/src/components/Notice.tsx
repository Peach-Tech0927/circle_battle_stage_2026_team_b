import type { ReactNode } from "react";

// 操作の結果や注意を伝える囲み。色だけに頼らず、必ず見出しの言葉でも種類を伝える。

type Kind = "error" | "success" | "info";

const styles: Record<Kind, string> = {
  error: "border-error-1",
  success: "border-success-2",
  info: "border-key-900",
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
      className={`rounded-12 border-[3px] bg-white p-4 ${styles[kind]}`}
    >
      <p className="text-std-17B-170 text-solid-gray-900">{title}</p>
      {children && <div className="mt-1 text-std-16N-170 text-solid-gray-800">{children}</div>}
    </div>
  );
}
