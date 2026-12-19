import { type AdminSubmissionDetail, adminSubmissionDetailSchema } from "@app/shared";
import { useCallback } from "react";
import { useParams } from "react-router";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { ActionResult } from "../components/ActionResult";
import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { LazyMarkdown } from "../components/LazyMarkdown";
import { PageTitle } from "../components/PageTitle";
import { Points } from "../components/Points";
import { SubmissionImages } from "../components/SubmissionImages";
import { UserLink } from "../components/UserLink";
import { displayName, formatDateTime } from "../format";
import { isId } from "../ids";
import {
  ActionButton,
  RowConfirm,
  type RowActions,
  useAdminAction,
  useLatestLoad,
} from "./adminApproval";
import { NotFoundPage } from "./NotFoundPage";

// 提出物の詳細（/admin/submissions/:progressId、#75）。サイトで提出された内容を読んで、承認・非承認する。
// 承認は、読み込んだときの版（submission.revision）を送る。見ていたあとにメンバーが直していたら 409 submission_changed が返るので、
// 理由を出して読み直す（useAdminAction が 409 で onDone を呼ぶ）。非承認の理由の入力と確認は、承認画面と同じ部品を使う。

/** 進捗がなければ null（404） */
async function fetchDetail(progressId: string): Promise<AdminSubmissionDetail | null> {
  const res = await client.api.admin.progress[":progressId"].submission.$get({
    param: { progressId },
  });
  // 404 で null に絞ったあとは型の上で失敗の状態が残らないので、number に広げて見る
  const status: number = res.status;
  if (status === 404) return null;
  if (!res.ok) throw responseError(status);
  return adminSubmissionDetailSchema.parse(await res.json());
}

export function AdminSubmissionDetailPage() {
  const { progressId = "" } = useParams();
  // ID の形でなければ、その提出物はない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(progressId)) return <NotFoundPage />;
  // 別の提出物へ移ったときに、前の内容や結果を残さないよう作り直す
  return <SubmissionDetail key={progressId} progressId={progressId} />;
}

function SubmissionDetail({ progressId }: { progressId: string }) {
  const fetcher = useCallback(() => fetchDetail(progressId), [progressId]);
  const { state, reload } = useLatestLoad(fetcher);
  const me = useMe();
  // 成功しても、状態や内容が変わっていても（409）、表示はサーバーの最新に合わせる
  const { result, ...actions } = useAdminAction(reload);
  const data = state.status === "ready" ? state.data : null;

  if (state.status === "ready" && data === null) return <NotFoundPage />;

  return (
    <>
      <div>
        <ButtonLink to="/admin/submissions" variant="text" size="sm" className="-ml-3">
          <span aria-hidden="true">←</span>
          承認待ちへ戻る
        </ButtonLink>
      </div>

      <PageTitle title={data ? data.task.title : "提出物"}>
        メンバーがサイトで提出した内容です。読んでから、承認・差し戻し・非承認を選びます。
      </PageTitle>

      <ActionResult result={result} />

      {state.status === "loading" && <Loading />}
      {/* 401 なら、メンバーの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="提出物を読み込めませんでした" reason={state.reason} onRetry={reload} />
      )}

      {data && (
        <>
          <Card title="提出した人と日時">
            <UserLink user={data.user} />
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
              <dt className="font-bold text-ink-muted">参加した日時</dt>
              <dd>{formatDateTime(data.joinedAt)}</dd>
              <dt className="font-bold text-ink-muted">提出した日時</dt>
              <dd>{formatDateTime(data.submittedAt)}</dd>
              {data.submission && (
                <>
                  <dt className="font-bold text-ink-muted">最後に直した日時</dt>
                  <dd>{formatDateTime(data.submission.updatedAt)}</dd>
                </>
              )}
              <dt className="font-bold text-ink-muted">配点</dt>
              <dd>
                <Points value={data.task.rewardPoints} />
              </dd>
            </dl>
          </Card>

          <Card title="提出の内容">
            {data.submission ? (
              <>
                <div className="w-full rounded-2xl bg-sand-50 px-4 py-3">
                  <LazyMarkdown>{data.submission.body}</LazyMarkdown>
                </div>
                {/* 添付した画像（#75 の PR 2）。押すと新しいタブで元の大きさを開く */}
                <SubmissionImages images={data.submission.images} label="提出された画像" />
              </>
            ) : (
              <p className="text-ink-muted">表示できる提出物はありません。</p>
            )}
            <Judgement data={data} mine={data.user.id === me.id} actions={actions} />
          </Card>
        </>
      )}
    </>
  );
}

/** 状態ごとの判定の欄。承認待ちなら承認・非承認のボタン、ほかの状態ではその状態を伝える文 */
function Judgement({
  data,
  mine,
  actions,
}: {
  data: AdminSubmissionDetail;
  mine: boolean;
  actions: RowActions;
}) {
  if (data.status === "completed") {
    return (
      <p>
        承認済み
        {data.grant && (
          <>
            （<Points value={data.grant.points} /> を付けました）
          </>
        )}
      </p>
    );
  }
  if (data.status === "in_progress") {
    return (
      <p className="text-ink-muted">判定の依頼は、取り下げか差し戻しで参加中に戻っています。</p>
    );
  }
  if (data.status === "released") {
    return <p className="text-ink-muted">この参加は取り消されています。</p>;
  }
  if (mine) {
    return (
      <p className="text-sm text-ink-muted">
        自分の分は承認できません。ほかの運営に依頼してください。
      </p>
    );
  }
  const label = `${displayName(data.user)} さんの「${data.task.title}」`;
  return (
    <>
      <div className="flex flex-wrap gap-4">
        <ActionButton
          variant="outline"
          actions={actions}
          target={{
            kind: "approve",
            id: data.progressId,
            label,
            points: data.task.rewardPoints,
            // 読み込んだときの版。見ていたあとにメンバーが直していたら、API が 409 submission_changed で断る
            submissionRevision: data.submission?.revision,
          }}
        >
          承認する
        </ActionButton>
        {/* 差し戻し（#78）。参加中に戻し、直してほしい点を伝える。提出した内容は残るので、本人が直して出し直せる */}
        <ActionButton
          variant="outline"
          actions={actions}
          target={{ kind: "sendBack", id: data.progressId, label }}
        >
          差し戻す
        </ActionButton>
        <ActionButton
          variant="text"
          actions={actions}
          target={{ kind: "reject", id: data.progressId, label }}
        >
          非承認にする
        </ActionButton>
      </div>
      <RowConfirm ids={[data.progressId]} actions={actions} />
    </>
  );
}
