import { type TimelineItem, type TimelineResponse, timelineResponseSchema } from "@app/shared";
import { client, responseError } from "../api";
import { Card } from "../components/Card";
import { EntryTaskTitle } from "../components/EntryTaskTitle";
import { LoadError, LoadMore, Loading } from "../components/LoadState";
import { Points } from "../components/Points";
import { UserLink } from "../components/UserLink";
import { formatDateTime } from "../format";
import { type Page, usePagedList } from "../usePagedList";
import { useLoad } from "../useLoad";

// ホームに置く「みんなの獲得」。全員の有効な獲得を新しい順に 30 件ずつ出し、「もっと見る」で続きを足す。

/** cursor を省くと最初のページ。続きは、前の応答の nextCursor をそのまま渡す */
async function fetchTimeline(cursor?: string): Promise<TimelineResponse> {
  const res = await client.api.timeline.$get({ query: cursor === undefined ? {} : { cursor } });
  if (!res.ok) throw responseError(res.status);
  return timelineResponseSchema.parse(await res.json());
}

const fetchFirstPage = () => fetchTimeline();

/** 新しい順（獲得した日時、同じなら ID の大きい順）。API の並びと同じ */
function newestFirst(a: TimelineItem, b: TimelineItem): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * refreshKey を変えると、最初のページを読み直す。ホームのお祝いで新しい出会いのポイントが届いたときに使う。
 * 読み直すあいだも前の一覧を出したままにし（useLoad）、読み直した最初のページの新しい行を先頭に足す
 * （「もっと見る」で足した行とフォーカスは残す）
 */
export function TimelineSection({ refreshKey = 0 }: { refreshKey?: number }) {
  const first = useLoad(fetchFirstPage, refreshKey);
  return (
    <Card title="みんなの獲得">
      {first.state.status === "loading" && <Loading />}
      {first.state.status === "error" && (
        <LoadError
          title="みんなの獲得を読み込めませんでした"
          reason={first.state.reason}
          onRetry={first.retry}
        />
      )}
      {first.state.status === "ok" && <TimelineList first={first.state.data} />}
    </Card>
  );
}

/**
 * usePagedList は最初のページを 1 回しか受け取らないので、読み直しで届いた最初のページのうち、
 * まだ出していない行を描画のときに足し、API と同じ新しい順に並べる。足すのはふつう新しい獲得で先頭に来るが、
 * 取り消しで最初のページが繰り上がると、まだ読んでいない古い行も入るので、並べ直して末尾に置く。
 * 読み直しで消えた行（取り消された獲得）は、ここでは消さない
 */
function TimelineList({ first }: { first: Page<TimelineItem> }) {
  const list = usePagedList(first, fetchTimeline);
  const shown = new Set(list.items.map((item) => item.id));
  const added = first.items.filter((item) => !shown.has(item.id));
  const items = added.length === 0 ? list.items : [...added, ...list.items].sort(newestFirst);
  if (items.length === 0) {
    return (
      <p>
        まだ、だれもポイントを獲得していません。タスクをクリアしたり、メンバーと会ったりすると、ここに表示されます。
      </p>
    );
  }
  return (
    <>
      <ol aria-label="みんなの獲得" className="flex w-full flex-col gap-1">
        {items.map((item) => (
          <li key={item.id} className="flex flex-col gap-1 rounded-2xl px-3 py-3 odd:bg-sand-50">
            {/* 読み上げでも「だれが・何を・何点」の順に伝わるよう、点数は文のすぐ後ろに置く */}
            <p className="flex flex-wrap items-center gap-x-1 gap-y-1">
              <UserLink user={item.user} />
              {/* 出会いの taskTitle は「△△ さんと会った」（付与した時点の相手の名前）なので、そのまま続ける */}
              <span className="break-all">
                {item.reason === "encounter" ? (
                  `さんが ${item.taskTitle}`
                ) : (
                  <>
                    さんが
                    <EntryTaskTitle item={item} />
                    をクリア
                  </>
                )}
              </span>
              <span className="ml-1 rounded-full bg-pink-100 px-2.5 py-0.5 font-num text-sm font-semibold text-pink-800">
                <Points value={item.points} signed />
              </span>
            </p>
            <p className="pl-10 text-xs text-ink-muted">
              <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
            </p>
          </li>
        ))}
      </ol>
      <LoadMore
        hasMore={list.hasMore}
        loading={list.loadingMore}
        error={list.error}
        onLoadMore={list.loadMore}
      />
    </>
  );
}
