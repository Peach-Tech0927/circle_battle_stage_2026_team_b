import {
  type ActiveTask,
  type MyHistoryItem,
  type MyHistoryResponse,
  type MySummaryResponse,
  TASK_TYPE_LABELS,
  myHistoryResponseSchema,
  mySummaryResponseSchema,
} from "@app/shared";
import { client, responseError } from "../api";
import { Avatar } from "../components/Avatar";
import { Badge } from "../components/Badge";
import { Card } from "../components/Card";
import { LoadError, LoadMore, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { PointStanding } from "../components/PointStanding";
import { TextLink } from "../components/TextLink";
import { displayName, formatDateTime, formatPoints, formatSignedPoints } from "../format";
import { myStatusTone } from "../taskDisplay";
import { type Page, usePagedList } from "../usePagedList";
import { useLoad } from "../useLoad";

// マイページ（/me）。自分のポイントと順位、取り組み中のタスク、獲得履歴（取り消しも含む）を出す。

async function fetchSummary(): Promise<MySummaryResponse> {
  const res = await client.api.me.summary.$get();
  if (!res.ok) throw responseError(res.status);
  return mySummaryResponseSchema.parse(await res.json());
}

async function fetchHistory(cursor: string): Promise<MyHistoryResponse> {
  const res = await client.api.me.history.$get({ query: { cursor } });
  if (!res.ok) throw responseError(res.status);
  return myHistoryResponseSchema.parse(await res.json());
}

const ACTIVE_STATUS_LABELS: Record<ActiveTask["status"], string> = {
  in_progress: "参加中",
  submitted: "承認待ち",
};

export function MePage() {
  const summary = useLoad(fetchSummary);
  return (
    <>
      <PageTitle title="マイページ">
        あなたのポイントと、取り組み中のタスク、獲得履歴です。
      </PageTitle>
      {summary.state.status === "loading" && <Loading />}
      {summary.state.status === "error" && (
        <LoadError
          title="マイページを読み込めませんでした"
          reason={summary.state.reason}
          onRetry={summary.retry}
        />
      )}
      {summary.state.status === "ok" && <MeContent data={summary.state.data} />}
    </>
  );
}

function MeContent({ data }: { data: MySummaryResponse }) {
  const name = displayName(data.user);
  return (
    <>
      <Card title="あなたの情報">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar url={data.user.avatarUrl} name={name} size="lg" />
          <div className="min-w-0">
            <p className="text-xl font-black break-all">{name}</p>
            <p className="text-sm break-all text-ink-muted">@{data.user.githubUsername}</p>
          </div>
        </div>
        <PointStanding {...data} />
      </Card>

      <Card title="取り組み中のタスク">
        {data.activeTasks.length === 0 ? (
          <p className="text-ink-muted">取り組み中のタスクはありません。</p>
        ) : (
          <ul aria-label="取り組み中のタスク" className="flex w-full flex-col gap-2">
            {data.activeTasks.map((active) => (
              <li
                key={active.progressId}
                className="flex flex-col gap-1 rounded-2xl bg-sand-50 px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <TextLink
                    to={`/tasks/${encodeURIComponent(active.task.id)}`}
                    className="break-all"
                  >
                    {active.task.title}
                  </TextLink>
                  <Badge tone={myStatusTone(active)}>{ACTIVE_STATUS_LABELS[active.status]}</Badge>
                </div>
                <p className="text-sm text-ink-muted">
                  {TASK_TYPE_LABELS[active.task.type]}・{formatPoints(active.task.rewardPoints)}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="獲得履歴">
        <MyHistoryList first={data.history} />
      </Card>
    </>
  );
}

function MyHistoryList({ first }: { first: Page<MyHistoryItem> }) {
  const list = usePagedList(first, fetchHistory);
  if (list.items.length === 0) {
    return <p className="text-ink-muted">まだ、ポイントを獲得していません。</p>;
  }
  return (
    <>
      <ol aria-label="獲得履歴" className="flex w-full flex-col divide-y divide-sand-200">
        {list.items.map((item) => (
          <MyHistoryRow key={item.id} item={item} />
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

/**
 * 履歴の 1 行。取り消しの行と、あとで取り消された獲得は、ラベルの言葉と説明でも見分けられるようにする。
 * 取り消された獲得の点数には打ち消し線を引くが、それだけに頼らず「取り消し済み」とも書く。
 * 出会いの行の taskTitle は「△△ さんと会った」なので『』で囲まず、取り消しの説明も出会いの言い方にする。
 * 取り消しの行が出会いの取り消しかどうかは、API が返す reversedReason で決める（取り消した付与が次のページにあっても分かる）
 */
function MyHistoryRow({ item }: { item: MyHistoryItem }) {
  const reversedGrant = (item.reason === "task" || item.reason === "encounter") && item.reversed;
  const encounter =
    item.reason === "encounter" ||
    (item.reason === "reversal" && item.reversedReason === "encounter");
  return (
    <li className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="flex flex-wrap items-center gap-2">
          {item.reason === "reversal" && <Badge tone="neutral">取り消し</Badge>}
          {reversedGrant && <Badge tone="neutral">取り消し済み</Badge>}
          {item.reason === "adjustment" && <Badge tone="neutral">運営による修正</Badge>}
          <span className="break-all">{encounter ? item.taskTitle : `『${item.taskTitle}』`}</span>
        </p>
        {item.reason === "reversal" && (
          <p className="text-sm text-ink-muted">
            {encounter
              ? "出会いの記録が取り消されたため、ポイントを差し引きました。"
              : "承認が取り消されたため、ポイントを差し引きました。"}
          </p>
        )}
        {reversedGrant && (
          <p className="text-sm text-ink-muted">
            {encounter
              ? "この獲得は、あとで出会いの記録が取り消されました。"
              : "この獲得は、あとで承認が取り消されました。"}
          </p>
        )}
        <p className="text-xs text-ink-muted">
          <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
        </p>
      </div>
      <p
        className={`shrink-0 font-num text-lg font-semibold ${
          reversedGrant ? "text-ink-muted line-through" : "text-ink"
        }`}
      >
        {formatSignedPoints(item.points)}
      </p>
    </li>
  );
}
