import { type TimelineItem, type TimelineResponse, timelineResponseSchema } from "@app/shared";
import { client, responseError } from "../api";
import { Card } from "../components/Card";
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

export function TimelineSection() {
  const first = useLoad(fetchFirstPage);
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

function TimelineList({ first }: { first: Page<TimelineItem> }) {
  const list = usePagedList(first, fetchTimeline);
  if (list.items.length === 0) {
    return (
      <p>まだ、だれもポイントを獲得していません。タスクをクリアすると、ここに表示されます。</p>
    );
  }
  return (
    <>
      <ol aria-label="みんなの獲得" className="flex w-full flex-col gap-1">
        {list.items.map((item) => (
          <li key={item.id} className="flex flex-col gap-1 rounded-2xl px-3 py-3 odd:bg-sand-50">
            {/* 読み上げでも「だれが・何を・何点」の順に伝わるよう、点数は文のすぐ後ろに置く */}
            <p className="flex flex-wrap items-center gap-x-1 gap-y-1">
              <UserLink user={item.user} />
              <span className="break-all">さんが『{item.taskTitle}』をクリア</span>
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
