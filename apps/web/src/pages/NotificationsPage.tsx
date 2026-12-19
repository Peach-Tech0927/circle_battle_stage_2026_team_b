import {
  type NotificationItem,
  type NotificationListResponse,
  notificationListResponseSchema,
} from "@app/shared";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { client, responseError } from "../api";
import { ActionResult, type ActionResultValue } from "../components/ActionResult";
import { Badge } from "../components/Badge";
import { Button, focusRing } from "../components/Button";
import { LoadError, LoadMore, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { formatDateTime } from "../format";
import {
  NOTIFICATION_KIND_LABELS,
  NotificationHeadline,
  notificationTarget,
} from "../notificationDisplay";
import { useUnreadCount } from "../unreadCount";
import { type Page, usePagedList } from "../usePagedList";
import { useLoad } from "../useLoad";

// お知らせの一覧（/notifications、#61）。運営のお知らせ・タスクの公開・自分の参加の出来事を混ぜて、新しい順に 20 件ずつ出す。
// 開いただけでは既読にしない。行を押したとき（押した先へ移る前）と、「すべて既読にする」で既読にする。

/** cursor を省くと最初のページ。続きは、前の応答の nextCursor をそのまま渡す */
async function fetchNotifications(cursor?: string): Promise<NotificationListResponse> {
  const res = await client.api.notifications.$get({
    query: cursor === undefined ? {} : { cursor },
  });
  if (!res.ok) throw responseError(res.status);
  return notificationListResponseSchema.parse(await res.json());
}

const fetchFirstPage = () => fetchNotifications();

export function NotificationsPage() {
  const first = useLoad(fetchFirstPage);
  return (
    <>
      <PageTitle title="お知らせ">
        運営からのお知らせ、新しいタスク、あなたの参加の承認などをお知らせします。
      </PageTitle>
      {first.state.status === "loading" && <Loading />}
      {first.state.status === "error" && (
        <LoadError
          title="お知らせを読み込めませんでした"
          reason={first.state.reason}
          onRetry={first.retry}
        />
      )}
      {first.state.status === "ok" && <NotificationList first={first.state.data} />}
    </>
  );
}

function NotificationList({ first }: { first: Page<NotificationItem> }) {
  const list = usePagedList(first, fetchNotifications);
  const { count, isMarked, markRead, markAllRead } = useUnreadCount();
  /**
   * 「すべて既読にする」で既読の表示にした行。押した時点で出ていた行だけを入れ、あとから「もっと見る」で足した行は API の read に従う。
   * 押したらすぐ既読の表示にし、失敗したら空に戻す
   */
  const [allRead, setAllRead] = useState<ReadonlySet<string>>(new Set());
  const [markingAll, setMarkingAll] = useState(false);
  const markingAllRef = useRef(false);
  const [result, setResult] = useState<ActionResultValue | null>(null);

  /** 行に未読の印を出すか。API の上で未読で、この画面でまだ既読にしていないとき */
  const unread = (item: NotificationItem) =>
    !item.read && !isMarked(item.id) && !allRead.has(item.id);
  const hasUnreadRow = list.items.some(unread);

  async function onMarkAllRead() {
    // 応答を待つあいだにもう一度押されても、重ねて送らない
    if (markingAllRef.current) return;
    markingAllRef.current = true;
    setMarkingAll(true);
    setResult(null);
    setAllRead(new Set(list.items.map((item) => item.id)));
    try {
      const outcome = await markAllRead();
      if (outcome === "unauthorized") {
        setAllRead(new Set());
        setResult({ kind: "unauthorized" });
        return;
      }
      setResult({ kind: "success", title: "すべて既読にしました" });
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error("すべて既読にできませんでした", e);
      setAllRead(new Set());
      setResult({
        kind: "error",
        title: "すべて既読にできませんでした",
        message: "処理に失敗しました。もう一度お試しください。",
      });
    } finally {
      markingAllRef.current = false;
      setMarkingAll(false);
    }
  }

  if (list.items.length === 0) return <p>お知らせはまだありません。</p>;

  return (
    <>
      {/* 押すとボタンが消えることがあるので、結果が出たらここへフォーカスを移す */}
      <ActionResult result={result} />
      {/* 未読の行か未読の件数があるときだけ出す。送信中は、押したボタンを残して「送信中…」にする */}
      {(markingAll || hasUnreadRow || count > 0) && (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={onMarkAllRead} aria-disabled={markingAll}>
            {markingAll ? "送信中…" : "すべて既読にする"}
          </Button>
        </div>
      )}
      <ul aria-label="お知らせの一覧" className="flex flex-col gap-3">
        {list.items.map((item) => (
          <NotificationRow
            key={item.id}
            item={item}
            unread={unread(item)}
            onOpen={() => markRead(item.id, !item.read)}
          />
        ))}
      </ul>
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
 * 一覧の 1 行。行全体が押した先へのリンクで、読み上げでは「種類・未読・見出し・日時」の順に伝わる。
 * 未読は色だけでなく、「未読」の言葉と太字の見出しで伝える
 */
function NotificationRow({
  item,
  unread,
  onOpen,
}: {
  item: NotificationItem;
  unread: boolean;
  onOpen: () => void;
}) {
  const target = notificationTarget(item);
  const content = (
    <>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Badge tone="neutral">{NOTIFICATION_KIND_LABELS[item.kind]}</Badge>
        {unread && <Badge>未読</Badge>}
      </span>
      <span className={`break-all text-ink ${unread ? "font-bold" : ""}`}>
        <NotificationHeadline item={item} />
      </span>
      <span className="text-xs text-ink-muted">
        <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
      </span>
    </>
  );
  const box = "flex flex-col gap-1.5 rounded-3xl bg-white p-4 shadow-soft";
  return (
    <li>
      {target === null ? (
        // 押した先のタスクがない通知（ふつうは起きない）は、押せない行にする
        <div className={box}>{content}</div>
      ) : (
        // 既読の送信は待たずに、押した先へ移る（送信は useUnreadCount が引き受ける）
        <Link
          to={target}
          onClick={onOpen}
          className={`${box} transition-shadow hover:shadow-lift ${focusRing}`}
        >
          {content}
        </Link>
      )}
    </li>
  );
}
