import { formatPoints, formatRank } from "../format";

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
    <dl className="grid w-full grid-cols-1 gap-4 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.label} className="rounded-8 border border-solid-gray-420 p-4">
          <dt className="text-std-16B-170 text-solid-gray-900">{item.label}</dt>
          <dd className="mt-1 flex flex-wrap items-baseline gap-x-4">
            <span className="text-std-28B-150 text-solid-gray-900">
              {formatPoints(item.points)}
            </span>
            <span>
              順位: <span className="text-std-16B-170">{formatRank(item.rank)}</span>
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
