/** 数字の印に出す文字。10 件以上は「9+」 */
function badgeText(count: number): string {
  return count >= 10 ? "9+" : String(count);
}

/**
 * リンクの右上に重ねる、件数の小さな丸（お知らせのベルと、運営のナビの「承認待ち」）。0 件なら何も出さない。
 * 数字は読み上げない。件数は、使う側がリンクの名前（aria-label）で伝える。
 * 置く場所（absolute の位置）と、まわりの面に合わせた縁の色は className で渡す。リンクには relative を付ける
 */
export function CountBadge({ count, className }: { count: number; className: string }) {
  if (count <= 0) return null;
  return (
    <span
      aria-hidden="true"
      className={`absolute min-w-5 rounded-full bg-pink-300 px-1 text-center font-num text-xs leading-5 font-bold text-pink-900 ring-2 ${className}`}
    >
      {badgeText(count)}
    </span>
  );
}
