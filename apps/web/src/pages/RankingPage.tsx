import {
  type RankingPeriod,
  type RankingResponse,
  type RisingResponse,
  rankingResponseSchema,
  risingResponseSchema,
} from "@app/shared";
import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { Badge } from "../components/Badge";
import { ButtonLink } from "../components/Button";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { UserLink } from "../components/UserLink";
import { formatPoints, formatRank, formatSignedPoints, formatWeekRange } from "../format";
import { useLoad } from "../useLoad";

// ランキング（/ranking）。上に急上昇、下に今週・累計のランキングを出す。
// 期間は URL のクエリ（?period=total）に持たせ、ブラウザの「戻る」や URL の共有で同じ表示に戻れるようにする。

const PERIOD_LABELS: Record<RankingPeriod, string> = { week: "今週", total: "累計" };

/** URL のクエリから期間を読む。指定がないか、知らない値なら今週 */
function periodFrom(value: string | null): RankingPeriod {
  return value === "total" ? "total" : "week";
}

async function fetchRising(): Promise<RisingResponse> {
  const res = await client.api.ranking.rising.$get();
  if (!res.ok) throw responseError(res.status);
  return risingResponseSchema.parse(await res.json());
}

export function RankingPage() {
  const [searchParams] = useSearchParams();
  const period = periodFrom(searchParams.get("period"));

  const loadRanking = useCallback(async (): Promise<RankingResponse> => {
    const res = await client.api.ranking.$get({ query: { period } });
    if (!res.ok) throw responseError(res.status);
    return rankingResponseSchema.parse(await res.json());
  }, [period]);
  const ranking = useLoad(loadRanking);

  return (
    <>
      <PageTitle title="ランキング">
        タスクをクリアして獲得したポイントの順位です。同じポイントの人は同じ順位になります。
      </PageTitle>

      <RisingSection />

      <section aria-labelledby="ranking-heading" className="flex flex-col gap-4">
        <h2 id="ranking-heading" className="text-std-24B-150 text-solid-gray-900">
          {PERIOD_LABELS[period]}のランキング
        </h2>
        <nav aria-label="ランキングの期間" className="flex flex-wrap gap-3">
          {(["week", "total"] as const).map((value) => (
            <ButtonLink
              key={value}
              to={value === "week" ? "?period=week" : "?period=total"}
              variant={value === period ? "solid" : "outline"}
              size="sm"
              aria-current={value === period ? "page" : undefined}
            >
              {PERIOD_LABELS[value]}
            </ButtonLink>
          ))}
        </nav>

        {ranking.state.status === "loading" && <Loading />}
        {ranking.state.status === "error" && (
          <LoadError
            title="ランキングを読み込めませんでした"
            reason={ranking.state.reason}
            onRetry={ranking.retry}
          />
        )}
        {ranking.state.status === "ok" && <RankingList data={ranking.state.data} />}
      </section>
    </>
  );
}

function RankingList({ data }: { data: RankingResponse }) {
  const me = useMe();
  const label = PERIOD_LABELS[data.period];
  return (
    <>
      {data.period === "week" && (
        <p>期間: {formatWeekRange(data.weekStart, data.nextWeekStart)}（日本時間）</p>
      )}

      {/* 自分の順位と合計。一覧に載っていない（合計が 0 以下）ときも、ここで分かるようにする */}
      <dl className="flex flex-wrap gap-x-8 gap-y-1 rounded-8 border border-key-300 bg-key-50 px-4 py-3">
        <div className="flex gap-2">
          <dt className="text-std-16B-170">あなたの順位</dt>
          <dd>{formatRank(data.me.rank)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="text-std-16B-170">あなたの{label}の合計</dt>
          <dd>{formatPoints(data.me.points)}</dd>
        </div>
      </dl>

      {data.entries.length === 0 ? (
        <p>
          {data.period === "week"
            ? "今週はまだ、ポイントを獲得した人がいません。"
            : "まだ、ポイントを獲得した人がいません。"}
        </p>
      ) : (
        <ol aria-label={`${label}のランキング`} className="flex flex-col gap-2">
          {data.entries.map((entry) => {
            const isMe = entry.user.id === me.id;
            return (
              <li
                key={entry.user.id}
                // 自分の行は、薄いピンクの背景に加えて「あなた」の文字でも示す（色だけに頼らない）
                className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-8 border px-4 py-3 ${
                  isMe ? "border-key-900 bg-key-50" : "border-solid-gray-420 bg-white"
                }`}
              >
                <span className="w-12 shrink-0 text-std-20B-150 text-solid-gray-900">
                  {formatRank(entry.rank)}
                </span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <UserLink user={entry.user} />
                  {isMe && <Badge>あなた</Badge>}
                </span>
                <span className="text-std-18B-160 text-solid-gray-900">
                  {formatPoints(entry.points)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

/** 急上昇。今週の合計 − 先週の合計 が大きい順に 3 人まで。読み込めなくてもランキング本体は出す */
function RisingSection() {
  const rising = useLoad(fetchRising);
  return (
    <section
      aria-labelledby="rising-heading"
      className="flex flex-col gap-3 rounded-12 border border-key-300 bg-key-50 p-6"
    >
      <div>
        <h2 id="rising-heading" className="text-std-20B-150 text-solid-gray-900">
          急上昇
        </h2>
        <p className="mt-1">先週より今週のポイントが大きく伸びた人です（上位 3 人まで）。</p>
      </div>
      {rising.state.status === "loading" && <Loading />}
      {rising.state.status === "error" && (
        <LoadError
          title="急上昇を読み込めませんでした"
          reason={rising.state.reason}
          onRetry={rising.retry}
        />
      )}
      {/* 累計のタブを開いていても急上昇は今週の基準なので、ここにも今週の期間を出す */}
      {rising.state.status === "ok" && (
        <p>
          今週: {formatWeekRange(rising.state.data.weekStart, rising.state.data.nextWeekStart)}
          （日本時間）
        </p>
      )}
      {rising.state.status === "ok" &&
        (rising.state.data.entries.length === 0 ? (
          <p>今週は、まだ急上昇の人はいません。</p>
        ) : (
          <ol aria-label="急上昇" className="flex flex-col gap-2">
            {rising.state.data.entries.map((entry, index) => (
              <li
                key={entry.user.id}
                className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-8 bg-white px-4 py-3"
              >
                <span className="sr-only">{index + 1}番目</span>
                <UserLink user={entry.user} />
                <span className="text-std-18B-160 text-key-900">
                  {formatSignedPoints(entry.gain)}
                </span>
                <span>今週の合計 {formatPoints(entry.weekPoints)}</span>
              </li>
            ))}
          </ol>
        ))}
    </section>
  );
}
