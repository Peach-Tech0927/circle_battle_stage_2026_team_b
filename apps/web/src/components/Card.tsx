import type { ReactNode } from "react";

/** 内容のまとまりを置く白い面。枠線は引かず、影で背景から浮かせる */
export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-3xl bg-white p-5 shadow-soft sm:p-7">
      <h2 className="text-lg font-black text-ink">{title}</h2>
      <div className="mt-4 flex flex-col items-start gap-4 text-ink">{children}</div>
    </section>
  );
}
