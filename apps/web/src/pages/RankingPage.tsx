import {
  LIST_LIMIT,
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
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { PillNav } from "../components/PillNav";
import { Points } from "../components/Points";
import { UserLink } from "../components/UserLink";
import { formatRank, formatWeekRange } from "../format";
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
        タスクのクリアや、メンバーとの出会いで獲得したポイントの順位です。同じポイントの人は同じ順位になります。
      </PageTitle>

      <RisingSection />

      <section aria-labelledby="ranking-heading" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="ranking-heading" className="text-xl font-black">
            {PERIOD_LABELS[period]}のランキング
          </h2>
          <PillNav
            label="ランキングの期間"
            items={(["week", "total"] as const).map((value) => ({
              to: value === "week" ? "?period=week" : "?period=total",
              label: PERIOD_LABELS[value],
              current: value === period,
            }))}
          />
        </div>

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
        <p className="text-sm text-ink-muted">
          期間: {formatWeekRange(data.weekStart, data.nextWeekStart)}（日本時間）
        </p>
      )}

      {/* 自分の順位と合計。一覧に載っていない（合計が 0 以下、または上位 LIST_LIMIT 人の外）ときも、ここで分かるようにする */}
      <dl className="grid grid-cols-2 gap-2 sm:max-w-md">
        <div className="rounded-2xl bg-pink-100 px-4 py-3">
          <dt className="text-xs font-bold text-pink-800">あなたの順位</dt>
          <dd className="font-num text-2xl font-bold">{formatRank(data.me.rank)}</dd>
        </div>
        <div className="rounded-2xl bg-pink-100 px-4 py-3">
          <dt className="text-xs font-bold text-pink-800">あなたの{label}の合計</dt>
          <dd className="font-num text-2xl font-semibold">
            <Points value={data.me.points} />
          </dd>
        </div>
      </dl>

      {data.entries.length === 0 ? (
        <p className="rounded-3xl bg-sand-50 px-5 py-4 text-ink-muted">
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
                className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-3xl px-4 py-3 sm:px-5 ${
                  isMe ? "bg-pink-50 ring-2 ring-pink-300 ring-inset" : "bg-white shadow-soft"
                }`}
              >
                <span
                  className={`flex h-10 min-w-14 shrink-0 items-center justify-center rounded-full px-2 font-num text-lg font-bold ${
                    entry.rank === 1 ? "bg-butter-300 text-butter-800" : "bg-sand-200 text-ink"
                  }`}
                >
                  {formatRank(entry.rank)}
                </span>
                <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <UserLink user={entry.user} />
                  {isMe && <Badge>あなた</Badge>}
                </span>
                <span className="font-num text-xl font-semibold">
                  <Points value={entry.points} />
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {data.truncated && (
        <p className="text-sm text-ink-muted">上位 {LIST_LIMIT} 人までを表示しています。</p>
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
      className="flex flex-col gap-3 rounded-[2rem] bg-pink-100 p-5 sm:p-7"
    >
      <div>
        <h2 id="rising-heading" className="text-xl font-black">
          急上昇
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          先週より今週のポイントが大きく伸びた人です（上位 3 人まで）。
        </p>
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
        <p className="text-sm text-ink-muted">
          今週: {formatWeekRange(rising.state.data.weekStart, rising.state.data.nextWeekStart)}
          （日本時間）
        </p>
      )}
      {rising.state.status === "ok" &&
        (rising.state.data.entries.length === 0 ? (
          <p className="text-ink-muted">今週は、まだ急上昇の人はいません。</p>
        ) : (
          <ol aria-label="急上昇" className="grid grid-cols-1 gap-2 md:grid-cols-3">
            {rising.state.data.entries.map((entry, index) => (
              <li
                key={entry.user.id}
                className="flex flex-col gap-2 rounded-2xl bg-white px-4 py-3"
              >
                <span className="sr-only">{index + 1}番目</span>
                <UserLink user={entry.user} />
                <span className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-num text-2xl font-semibold text-pink-800">
                    <Points value={entry.gain} signed />
                  </span>
                  <span className="text-xs text-ink-muted">
                    今週の合計 <Points value={entry.weekPoints} />
                  </span>
                </span>
              </li>
            ))}
          </ol>
        ))}
    </section>
  );
}
