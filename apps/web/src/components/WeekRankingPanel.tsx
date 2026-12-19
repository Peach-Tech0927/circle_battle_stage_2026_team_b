import { type RankingResponse, rankingResponseSchema } from "@app/shared";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { formatWeekRange, pointsSpeech } from "../format";
import { useLoad } from "../useLoad";
import { ButtonLink } from "./Button";
import { Loading } from "./LoadState";
import { UserLink } from "./UserLink";

// ページの横に置く「今週のランキング」の小窓。上位 3 人と、ランキングのページへの入口を出す。
// ページの本筋ではないので、読み込めなかったときは目立つエラーにせず、短い文とランキングのページへの入口だけを出す。

async function fetchWeekRanking(): Promise<RankingResponse> {
  const res = await client.api.ranking.$get({ query: { period: "week" } });
  if (!res.ok) throw responseError(res.status);
  return rankingResponseSchema.parse(await res.json());
}

/** 小窓に出す人数。同じ順位の人が多くても、ここで切る（続きはランキングのページで見られる） */
const TOP = 3;

/** 順位の丸。1 位はロゴの黄色で塗る */
function RankMark({ rank }: { rank: number }) {
  return (
    <span
      className={`flex size-8 shrink-0 items-center justify-center rounded-full font-num text-base font-bold ${
        rank === 1 ? "bg-butter-300 text-butter-800" : "bg-sand-200 text-ink"
      }`}
    >
      {rank}
      <span className="sr-only">位</span>
    </span>
  );
}

/**
 * refreshKey を変えると読み直す。ホームのお祝いで出会いのポイントが届いた・取り消されたときに使う。
 * 読み直すあいだと、読み直しに失敗したときは、前の内容を出したままにする（useLoad）
 */
export function WeekRankingPanel({ refreshKey = 0 }: { refreshKey?: number }) {
  const me = useMe();
  const { state } = useLoad(fetchWeekRanking, refreshKey);

  return (
    <aside
      aria-labelledby="week-ranking-heading"
      className="flex flex-col gap-4 rounded-3xl bg-white p-5 shadow-soft sm:p-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 id="week-ranking-heading" className="text-lg font-black">
          今週のランキング
        </h2>
        {state.status === "ok" && (
          <p className="text-xs text-ink-muted">
            {formatWeekRange(state.data.weekStart, state.data.nextWeekStart)}
          </p>
        )}
      </div>

      {state.status === "loading" && <Loading />}
      {/* 横に添える小窓なので、失敗しても短い文だけにする。ログインの期限切れ（401）のときは、
          同じ画面の本体（みんなの獲得・タスクの一覧）の LoadError が、ログインし直す案内を出す */}
      {state.status === "error" && (
        <p className="text-sm text-ink-muted">ランキングを読み込めませんでした。</p>
      )}
      {state.status === "ok" &&
        (state.data.entries.length === 0 ? (
          <p className="text-sm text-ink-muted">今週はまだ、ポイントを獲得した人がいません。</p>
        ) : (
          <ol aria-label="今週のランキングの上位" className="flex flex-col gap-1">
            {state.data.entries.slice(0, TOP).map((entry) => {
              const isMe = entry.user.id === me.id;
              return (
                <li
                  key={entry.user.id}
                  className={`flex items-center gap-3 rounded-2xl px-3 py-2.5 ${isMe ? "bg-pink-50" : ""}`}
                >
                  <RankMark rank={entry.rank} />
                  <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 text-sm">
                    <UserLink user={entry.user} />
                    {/* 自分の行は、薄いピンクの背景に加えて言葉でも示す */}
                    {isMe && <span className="text-xs font-bold text-pink-700">（あなた）</span>}
                  </span>
                  {/* 数字と単位の大きさを変えているので、見える文字を隠し、読み上げ用の文を隣に置く（Points と同じ形） */}
                  <span aria-hidden="true" className="shrink-0 font-num text-lg font-semibold">
                    {entry.points}
                    <span className="ml-0.5 text-xs">pt</span>
                  </span>
                  <span className="sr-only">{pointsSpeech(entry.points)}</span>
                </li>
              );
            })}
          </ol>
        ))}

      <ButtonLink to="/ranking" variant="outline" size="sm" className="w-full">
        ランキングを見る
      </ButtonLink>
    </aside>
  );
}
