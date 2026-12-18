import { Link } from "react-router";
import { focusRing } from "./Button";

/**
 * 表示を切り替えるリンクの並び（タスクの種類、ランキングの期間など）。
 * いま選んでいるものは濃い色で塗り、aria-current でも伝える
 */
export function PillNav({
  label,
  items,
}: {
  /** 並び全体の名前（読み上げ用） */
  label: string;
  items: readonly { to: string; label: string; current: boolean }[];
}) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-2">
        {items.map((item) => (
          <li key={item.to}>
            <Link
              to={item.to}
              aria-current={item.current ? "page" : undefined}
              className={`flex min-h-11 items-center rounded-full px-5 text-sm whitespace-nowrap ${focusRing} ${
                item.current
                  ? "bg-ink font-bold text-white"
                  : "bg-white text-ink shadow-sm hover:bg-sand-50"
              }`}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
