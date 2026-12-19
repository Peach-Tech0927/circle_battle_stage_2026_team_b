import { type AnnouncementDetail, announcementDetailSchema } from "@app/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { client, RATE_LIMITED_MESSAGE, responseError } from "../api";
import { useMe } from "../auth";
import { ActionResult, type ActionResultValue } from "../components/ActionResult";
import { Button, ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { ConfirmAction } from "../components/ConfirmAction";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { formatDateTime } from "../format";
import { isId } from "../ids";
import { linkify } from "../linkify";
import { useUnreadCount } from "../unreadCount";
import { useLoad } from "../useLoad";

// 運営が手で書いたお知らせの詳細（/notifications/:id、#61）。タイトル・投稿した日時・本文を出す。書いた運営は出さない。
// 読み込めたら既読にする（GET では既読にならないので、画面から POST …/read を送る）。
// 運営には「編集」「削除」を出す。本当の権限チェックは API 側で行っている。

/** 見つからない（ない・自動の通知・ほかの人あて）は、例外にせず値で返す */
type Detail = { found: true; data: AnnouncementDetail } | { found: false };

export function NotificationDetailPage() {
  const { id = "" } = useParams();
  // ID の形でなければ、そのお知らせはない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(id)) {
    return (
      <>
        <BackToList />
        <NotFoundTitle />
      </>
    );
  }
  // 別のお知らせへ移ったら、読み込みも確認・結果も最初からやり直す
  return <NotificationDetail key={id} id={id} />;
}

function BackToList() {
  return (
    <div>
      <ButtonLink to="/notifications" variant="text" size="sm" className="-ml-3">
        <span aria-hidden="true">←</span>
        お知らせの一覧へ戻る
      </ButtonLink>
    </div>
  );
}

function NotFoundTitle() {
  return (
    <PageTitle title="お知らせが見つかりません">
      削除されたか、URL が間違っている可能性があります。
    </PageTitle>
  );
}

function NotificationDetail({ id }: { id: string }) {
  const me = useMe();
  const navigate = useNavigate();
  const { markRead } = useUnreadCount();
  const loadDetail = useCallback(async (): Promise<Detail> => {
    const res = await client.api.notifications[":id"].$get({ param: { id } });
    if (res.ok) return { found: true, data: announcementDetailSchema.parse(await res.json()) };
    // 401 や 500 はルートの型に出てこないので、number に広げて見る
    const status: number = res.status;
    if (status === 404) return { found: false };
    throw responseError(status);
  }, [id]);
  const { state, retry } = useLoad(loadDetail);

  /** 削除の確認を出しているところ。押した「削除」（やめたらフォーカスを戻す先）を持つ */
  const [confirming, setConfirming] = useState<{ opener: HTMLElement } | null>(null);
  const [deleting, setDeleting] = useState(false);
  const deletingRef = useRef(false);
  const [result, setResult] = useState<ActionResultValue | null>(null);

  // 読み込めたら既読にする。応答で既読なら送らない（件数も減らさない）。既読にする ID は URL の値ではなく、応答の ID
  const unreadId =
    state.status === "ok" && state.data.found && !state.data.data.read ? state.data.data.id : null;
  useEffect(() => {
    if (unreadId !== null) markRead(unreadId, true);
  }, [unreadId, markRead]);

  async function onDelete(detail: AnnouncementDetail) {
    // 応答を待つあいだに確定がもう一度押されても、重ねて送らない
    if (deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    setResult(null);
    const failed = "お知らせを削除できませんでした";
    try {
      const res = await client.api.admin.notifications[":id"].$delete({
        param: { id: detail.id },
      });
      if (res.status === 204) {
        // 全員の一覧から消えたので、一覧へ移る
        navigate("/notifications");
        return;
      }
      // requireAdmin が返す 401・403 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      setConfirming(null);
      if (status === 401) {
        setResult({ kind: "unauthorized" });
        return;
      }
      if (status === 404) {
        setResult({
          kind: "error",
          title: failed,
          message: "このお知らせは見つかりませんでした。すでに削除された可能性があります。",
        });
        return;
      }
      if (status === 403) {
        setResult({ kind: "error", title: failed, message: "この操作は運営のみ利用できます。" });
        return;
      }
      // 操作が多すぎた（レート制限）。まだ消えていないので、少し待ってから削除し直してもらう
      if (status === 429) {
        setResult({ kind: "error", title: failed, message: RATE_LIMITED_MESSAGE });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error("お知らせの削除に失敗しました", e);
      setConfirming(null);
      setResult({
        kind: "error",
        title: failed,
        message: "処理に失敗しました。もう一度お試しください。",
      });
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  }

  // どの表示でも、見出しを戻るリンクのすぐ後ろの同じ位置に置く（読み込み中 → 表示・失敗のあいだ、h1 のフォーカスが外れない）
  if (state.status === "loading") {
    return (
      <>
        <BackToList />
        <PageTitle title="お知らせ" />
        <Loading />
      </>
    );
  }
  if (state.status === "error") {
    return (
      <>
        <BackToList />
        <PageTitle title="お知らせ" />
        <LoadError title="お知らせを読み込めませんでした" reason={state.reason} onRetry={retry} />
      </>
    );
  }
  if (!state.data.found) {
    return (
      <>
        <BackToList />
        <NotFoundTitle />
      </>
    );
  }

  const detail = state.data.data;
  return (
    <>
      <BackToList />
      <PageTitle title={detail.title}>
        <time dateTime={detail.createdAt}>{formatDateTime(detail.createdAt)}</time> に投稿
      </PageTitle>

      {/* 削除に失敗したときの結果。確認が閉じるので、ここへフォーカスを移す */}
      <ActionResult result={result} />

      <Card title="本文">
        {/* 改行をそのまま見せ、https:// の URL だけをリンクにする */}
        <p className="w-full leading-relaxed break-all whitespace-pre-wrap">
          {linkify(detail.body)}
        </p>
      </Card>

      {me.isAdmin && (
        <>
          <div className="flex flex-wrap gap-3">
            <ButtonLink
              to={`/admin/notifications/${encodeURIComponent(detail.id)}/edit`}
              variant="outline"
              size="sm"
            >
              編集
            </ButtonLink>
            <Button
              variant="outline"
              size="sm"
              onClick={(e) => {
                if (confirming || deletingRef.current) return;
                setResult(null);
                setConfirming({ opener: e.currentTarget });
              }}
            >
              削除
            </Button>
          </div>
          {confirming && (
            <ConfirmAction
              question="このお知らせを削除しますか？"
              detail={<p>全員のお知らせの一覧から消えます。元に戻せません。</p>}
              confirmLabel="削除を確定する"
              danger
              opener={confirming.opener}
              busy={deleting}
              onConfirm={() => void onDelete(detail)}
              onCancel={() => setConfirming(null)}
            />
          )}
        </>
      )}
    </>
  );
}
