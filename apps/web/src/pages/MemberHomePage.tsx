import { type MySummaryResponse, mySummaryResponseSchema } from "@app/shared";
import { type Ref, useCallback, useRef, useState } from "react";
import { client, responseError } from "../api";
import { useAuth, useMe } from "../auth";
import { Button, ButtonLink, focusRing } from "../components/Button";
import { Loading } from "../components/LoadState";
import { PageTitle, focusPageTitle } from "../components/PageTitle";
import { WeekRankingPanel } from "../components/WeekRankingPanel";
import { displayName, formatRank, pointsSpeech } from "../format";
import { useLoad } from "../useLoad";
import { EncounterCelebration } from "./EncounterCelebration";
import { TimelineSection } from "./TimelineSection";

// メンバー画面のホーム。ログインした全員（運営も含む）が使う。
// 上にあいさつと自分の数字（今週・累計のポイント、参加中・承認待ちの件数）、下にみんなの獲得と今週のランキングを出す。
// 出会いのポイントが届いたら、あいさつの上にお祝いのカードを出し、数字・みんなの獲得・今週のランキングを読み直す
// （届いた行が取り消されたときも読み直す。読み直すあいだも前の内容を出したままにする）。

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
      {/* 単位の「件」は Zen Maru Gothic で出るので、読み込んでいる太さ（700）にそろえる。5 桁以上は枠に収まるよう小さくする */}
      <dd className={`font-num font-bold ${value >= 10000 ? "text-xl" : "text-2xl"}`}>
        {unit === "pt" ? (
          // 「pt」は読み上げで「ピーティー」と読まれることがあるので、見える文字を隠し、読み上げ用の文を隣に置く
          <>
            <span aria-hidden="true">
              {value}
              <span className="ml-0.5 text-sm">{unit}</span>
            </span>
            <span className="sr-only">{pointsSpeech(value)}</span>
          </>
        ) : (
          <>
            {value}
            <span className="ml-0.5 text-sm">{unit}</span>
          </>
        )}
      </dd>
    </div>
  );
}

/**
 * あいさつと自分の数字。数字を読み込めなくても、あいさつとタスクへの入口は出す。
 * refreshKey を変えると数字を読み直す。ref は、お祝いのカードを閉じたときのフォーカスの移り先
 */
function Greeting({ ref, refreshKey }: { ref: Ref<HTMLElement>; refreshKey: number }) {
  const me = useMe();
  const { reload } = useAuth();
  const summary = useLoad(fetchSummary, refreshKey);
  const data = summary.state.status === "ok" ? summary.state.data : null;
  const name = displayName(me);

  return (
    // お祝いのカードが消えたときに、プログラムからだけフォーカスを移す。移った先が分かるよう、
    // ほかのフォーカスの移り先（ActionResult・LoadMore・ConfirmAction）と同じ枠を出す
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="あいさつ"
      className={`flex flex-col gap-5 rounded-[2rem] bg-pink-100 p-5 sm:p-7 lg:flex-row lg:items-center lg:justify-between ${focusRing}`}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div>
          <p className="text-sm font-bold text-pink-800">おかえりなさい</p>
          <p className="mt-1 text-xl font-black break-all sm:text-2xl">
            {name} さん
            {data && data.weekRank !== null && `、今週は ${formatRank(data.weekRank)} です`}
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
      {/* 数字はおまけの情報なので、失敗しても大きなエラーにはせず、短い文とボタンだけを出す */}
      {summary.state.status === "error" &&
        (summary.state.reason === "unauthorized" ? (
          // やり直しても 401 が続くだけなので、LoadError と同じく、ログイン状態を確かめ直してログインページへ移す
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            <p>ログインの期限が切れました。</p>
            <Button variant="text" size="sm" onClick={reload}>
              ログインし直す
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm text-ink-muted">
            <p>あなたのポイントを読み込めませんでした。</p>
            {/* 押すと読み込み中に替わってボタンが消えるので、先にページの見出しへフォーカスを移す */}
            <Button
              variant="text"
              size="sm"
              onClick={() => {
                focusPageTitle();
                summary.retry();
              }}
            >
              もう一度読み込む
            </Button>
          </div>
        ))}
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
  // 増やすと、あいさつの数字・みんなの獲得・今週のランキングを読み直す
  const [refreshKey, setRefreshKey] = useState(0);
  const greeting = useRef<HTMLElement>(null);
  const refresh = useCallback(() => setRefreshKey((n) => n + 1), []);
  // お祝いのカードは、あいさつのすぐ上にあるので、消えたらあいさつへフォーカスを移す
  const focusGreeting = useCallback(() => greeting.current?.focus(), []);
  return (
    <>
      <PageTitle title="ホーム" hidden />
      <EncounterCelebration onNewGrants={refresh} onFocusLost={focusGreeting} />
      <Greeting ref={greeting} refreshKey={refreshKey} />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <TimelineSection refreshKey={refreshKey} />
        <WeekRankingPanel refreshKey={refreshKey} />
      </div>
    </>
  );
}
