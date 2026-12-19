import { UNREAD_COUNT_CAP } from "@app/shared";
import { Link, useMatch } from "react-router";
import { useUnreadCount } from "../unreadCount";
import { focusRing } from "./Button";

/** 数字の印に出す文字。10 件以上は「9+」 */
function badgeText(count: number): string {
  return count >= 10 ? "9+" : String(count);
}

/** リンクの名前。数字の印は読み上げないので、件数はここで伝える */
function bellLabel(count: number): string {
  if (count <= 0) return "お知らせ";
  if (count >= UNREAD_COUNT_CAP) return `お知らせ（未読 ${UNREAD_COUNT_CAP} 件以上）`;
  return `お知らせ（未読 ${count} 件）`;
}

/**
 * ヘッダーのベル（#61）。押すとお知らせの一覧へ移る。押せる範囲は 44px 四方。
 * 未読があれば右上に件数の小さな丸を出す（ナビの現在地と同じ pink-300 と pink-900 の組み合わせ）。
 * 一覧・詳細にいるあいだは aria-current を付け、見た目でも薄いピンクの面で示す
 * （ナビの現在地と同じ pink-300 の面にすると、件数の丸が面に溶けて見えなくなるため）
 */
export function NotificationBell() {
  const { count } = useUnreadCount();
  const current = useMatch("/notifications/*") !== null;
  return (
    <Link
      to="/notifications"
      aria-label={bellLabel(count)}
      aria-current={current ? "page" : undefined}
      className={`relative flex size-11 shrink-0 items-center justify-center rounded-full ${focusRing} ${
        current ? "bg-pink-100 text-pink-800" : "text-ink-muted hover:bg-sand-50 hover:text-ink"
      }`}
    >
      {/* 線のベル。名前はリンクの aria-label で付けるので、絵は読み上げない */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="size-6"
      >
        <path d="M6 9a6 6 0 0 1 12 0c0 6.5 2.5 8 2.5 8h-17S6 15.5 6 9" />
        <path d="M10 20.5a2.2 2.2 0 0 0 4 0" />
      </svg>
      {count > 0 && (
        <span
          aria-hidden="true"
          className="absolute top-0.5 right-0 min-w-5 rounded-full bg-pink-300 px-1 text-center font-num text-xs leading-5 font-bold text-pink-900 ring-2 ring-cream"
        >
          {badgeText(count)}
        </span>
      )}
    </Link>
  );
}
