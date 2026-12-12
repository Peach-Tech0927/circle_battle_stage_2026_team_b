import type { ReactNode } from "react";

/** 内容のまとまりを囲む枠 */
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-12 border border-solid-gray-420 bg-white p-6">
      <h2 className="text-std-20B-150 text-solid-gray-900">{title}</h2>
      <div className="mt-3 flex flex-col items-start gap-4 text-std-16N-170 text-solid-gray-800">
        {children}
      </div>
    </section>
  );
}
