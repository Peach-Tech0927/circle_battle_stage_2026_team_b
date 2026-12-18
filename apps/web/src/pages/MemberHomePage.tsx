import { type MySummaryResponse, mySummaryResponseSchema } from "@app/shared";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { Button, ButtonLink } from "../components/Button";
import { Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { WeekRankingPanel } from "../components/WeekRankingPanel";
import { displayName } from "../format";
import { useLoad } from "../useLoad";
import { TimelineSection } from "./TimelineSection";

// メンバー画面のホーム。ログインした全員（運営も含む）が使う。
// 上にあいさつと自分の数字（今週・累計のポイント、参加中・承認待ちの件数）、下にみんなの獲得と今週のランキングを出す。

async function fetchSummary(): Promise<MySummaryResponse> {
  const res = await client.api.me.summary.$get();
  if (!res.ok) throw responseError(res.status);
  return mySummaryResponseSchema.parse(await res.json());
}

/** あいさつの帯に並べる数字 1 つ */
function Stat({ label, value, unit }: { label: string; value: number; unit: string }) {
  return (
    <div className="rounded-2xl bg-white px-4 py-3">
      <dt className="text-xs font-bold text-ink-muted">{label}</dt>
      <dd className="font-num text-2xl font-semibold">
        {value}
        <span className="ml-0.5 text-sm">{unit}</span>
      </dd>
    </div>
  );
}

/** あいさつと自分の数字。数字を読み込めなくても、あいさつとタスクへの入口は出す */
function Greeting() {
  const me = useMe();
  const summary = useLoad(fetchSummary);
  const data = summary.state.status === "ok" ? summary.state.data : null;
  const name = displayName(me);

  return (
    <section
      aria-label="あいさつ"
      className="flex flex-col gap-5 rounded-[2rem] bg-pink-100 p-5 sm:p-7 lg:flex-row lg:items-center lg:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div>
          <p className="text-sm font-bold text-pink-800">おかえりなさい</p>
          <p className="mt-1 text-xl font-black break-all sm:text-2xl">
            {name} さん
            {data && data.weekRank !== null && `、今週は ${data.weekRank}位 です`}
          </p>
          <p className="mt-1 text-sm break-all text-ink-muted">
            <span className="sr-only">GitHub のユーザー名 </span>@{me.githubUsername}
            <span aria-hidden="true">・</span>
            <span className="sr-only">権限 </span>
            {me.isAdmin ? "運営" : "メンバー"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink to="/tasks" size="sm">
            タスクを見る
          </ButtonLink>
          {/* 運営の人にだけ出す。本当の権限チェックは API 側で行っている */}
          {me.isAdmin && (
            <ButtonLink to="/admin/tasks/new" variant="outline" size="sm">
              タスク作成
            </ButtonLink>
          )}
        </div>
      </div>

      {summary.state.status === "loading" && <Loading />}
      {summary.state.status === "error" && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <p>あなたのポイントを読み込めませんでした。</p>
          <Button variant="text" size="sm" onClick={summary.retry}>
            もう一度読み込む
          </Button>
        </div>
      )}
      {data && (
        <dl
          aria-label="あなたの数字"
          className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:w-[28rem] lg:shrink-0"
        >
          <Stat label="今週" value={data.weekPoints} unit="pt" />
          <Stat label="累計" value={data.totalPoints} unit="pt" />
          <Stat
            label="参加中"
            value={data.activeTasks.filter((task) => task.status === "in_progress").length}
            unit="件"
          />
          <Stat
            label="承認待ち"
            value={data.activeTasks.filter((task) => task.status === "submitted").length}
            unit="件"
          />
        </dl>
      )}
    </section>
  );
}

export function MemberHomePage() {
  return (
    <>
      <PageTitle title="ホーム" hidden />
      <Greeting />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <TimelineSection />
        <WeekRankingPanel />
      </div>
    </>
  );
}
