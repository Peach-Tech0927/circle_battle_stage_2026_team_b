import { formatRank } from "../format";

/** 累計・今週のポイントと順位を並べる。マイページとユーザーのページで使う */
export function PointStanding({
  totalPoints,
  weekPoints,
  totalRank,
  weekRank,
}: {
  totalPoints: number;
  weekPoints: number;
  totalRank: number | null;
  weekRank: number | null;
}) {
  const items = [
    { label: "累計", points: totalPoints, rank: totalRank },
    { label: "今週", points: weekPoints, rank: weekRank },
  ];
  return (
    <dl className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.label} className="rounded-2xl bg-pink-50 px-5 py-4">
          <dt className="text-sm font-bold text-ink-muted">{item.label}</dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-4">
            <span className="font-num text-3xl font-semibold text-ink">
              {item.points}
              <span className="ml-0.5 text-base">pt</span>
            </span>
            <span className="text-sm text-ink-muted">
              順位: <span className="font-bold text-ink">{formatRank(item.rank)}</span>
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
