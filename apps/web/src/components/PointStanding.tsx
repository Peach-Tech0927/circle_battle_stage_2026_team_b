import { formatRank, pointsSpeech } from "../format";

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
            {/* 数字と単位の大きさを変えているので Points は使わず、同じ形（見える文字を隠し、読み上げ用の文を隣に置く）にする。
                dd には順位も入るので、隠すのは数字と単位だけにする */}
            <span aria-hidden="true" className="font-num text-3xl font-semibold text-ink">
              {item.points}
              <span className="ml-0.5 text-base">pt</span>
            </span>
            <span className="sr-only">{pointsSpeech(item.points)}</span>
            <span className="text-sm text-ink-muted">
              順位: <span className="font-bold text-ink">{formatRank(item.rank)}</span>
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
