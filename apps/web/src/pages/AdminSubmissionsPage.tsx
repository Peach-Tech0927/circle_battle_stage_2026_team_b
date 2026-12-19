import {
  type AdminRecentGrant,
  type AdminSubmission,
  LIST_LIMIT,
  TASK_TYPE_LABELS,
  adminRecentGrantsResponseSchema,
  adminSubmissionsResponseSchema,
} from "@app/shared";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { ActionResult } from "../components/ActionResult";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { Points } from "../components/Points";
import { TextLink } from "../components/TextLink";
import { UserLink } from "../components/UserLink";
import { displayName, formatDateTime } from "../format";
import {
  ActionButton,
  RowConfirm,
  type RowActions,
  useAdminAction,
  useLatestLoad,
} from "./adminApproval";

// 運営の承認画面（/admin/submissions）。承認待ちの一覧から承認・非承認し、最近の承認を取り消せる。
// サイトで提出するタスク（#75）の行は、内容を読んでから判定するため、ボタンの代わりに提出物の詳細の画面へのリンクを出す。

type Lists = {
  submissions: AdminSubmission[];
  /** 承認待ちを上限（LIST_LIMIT）で切ったかどうか */
  submissionsTruncated: boolean;
  recent: AdminRecentGrant[];
};

/** 承認待ちと最近の承認を、同時に読む */
async function fetchLists(): Promise<Lists> {
  const [submissionsRes, recentRes] = await Promise.all([
    client.api.admin.submissions.$get(),
    client.api.admin["recent-grants"].$get(),
  ]);
  // どちらかが 401 なら、ログインし直す案内を出せるよう UnauthorizedError にする（401 は型に出てこないので number で見る）
  const failed: number[] = [submissionsRes, recentRes]
    .filter((res) => !res.ok)
    .map((res) => res.status);
  if (failed.length > 0) throw responseError(failed.includes(401) ? 401 : failed[0]!);
  const submissions = adminSubmissionsResponseSchema.parse(await submissionsRes.json());
  return {
    submissions: submissions.items,
    submissionsTruncated: submissions.truncated,
    recent: adminRecentGrantsResponseSchema.parse(await recentRes.json()).items,
  };
}

export function AdminSubmissionsPage() {
  const me = useMe();
  const { state, setState, reload } = useLatestLoad(fetchLists);
  const { result, ...actions } = useAdminAction((target, ok) => {
    // 成功した行は、読み直しを待たずに一覧から外す（応答を待つあいだに同じ行をもう一度押させない）
    if (ok) {
      setState((current) =>
        current.status === "ready"
          ? {
              status: "ready",
              data: {
                ...current.data,
                submissions: current.data.submissions.filter(
                  (item) => target.kind === "reverse" || item.progressId !== target.id,
                ),
                recent: current.data.recent.filter(
                  (item) => target.kind !== "reverse" || item.entryId !== target.id,
                ),
              },
            }
          : current,
      );
    }
    reload();
  });

  return (
    <>
      <PageTitle title="承認待ち">
        メンバーから判定の依頼が届いた参加の一覧です。Discord
        で提出物を確認してから、承認・差し戻し・非承認を選びます。直せば承認できるものは、差し戻してください。サイトで提出された分は「提出物を見る」から判定します。タスク名を押すと、タスクの説明と参加者を確かめられます。
      </PageTitle>

      <ActionResult result={result} />

      {state.status === "loading" && <Loading />}
      {/* 401 なら、メンバーの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="一覧を読み込めませんでした" reason={state.reason} onRetry={reload} />
      )}

      {state.status === "ready" && (
        <>
          <Card title={`承認待ち（${state.data.submissions.length} 件）`}>
            {state.data.submissions.length === 0 ? (
              <p className="text-ink-muted">承認待ちの参加はありません。</p>
            ) : (
              <ul className="flex w-full flex-col gap-3">
                {state.data.submissions.map((item) => (
                  <SubmissionRow
                    key={item.progressId}
                    item={item}
                    mine={item.user.id === me.id}
                    actions={actions}
                  />
                ))}
              </ul>
            )}
            {state.data.submissionsTruncated && (
              <p className="text-sm text-ink-muted">
                依頼が古い順に {LIST_LIMIT} 件までを表示しています。
              </p>
            )}
          </Card>

          <Card title="最近の承認">
            <p className="text-sm text-ink-muted">
              間違えて承認したときは、ここから取り消せます。取り消すと承認待ちに戻ります。
            </p>
            {state.data.recent.length === 0 ? (
              <p className="text-ink-muted">まだ承認したものはありません。</p>
            ) : (
              <ul className="flex w-full flex-col gap-3">
                {state.data.recent.map((item) => (
                  <RecentGrantRow
                    key={item.entryId}
                    item={item}
                    mine={item.user.id === me.id}
                    actions={actions}
                  />
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
    </>
  );
}

type RowProps<T> = {
  item: T;
  /** 自分の参加か。自分の分は操作できないので、ボタンの代わりに理由を出す */
  mine: boolean;
  actions: RowActions;
};

function SubmissionRow({ item, mine, actions }: RowProps<AdminSubmission>) {
  const label = `${displayName(item.user)} さんの「${item.task.title}」`;
  const site = item.task.submissionMethod === "site";
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <UserLink user={item.user} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">GitHub</dt>
        <dd className="break-all">{item.user.githubUsername}</dd>
        <dt className="font-bold text-ink-muted">タスク</dt>
        <dd className="break-all">
          <TextLink to={`/admin/tasks/${item.task.id}/participants`}>{item.task.title}</TextLink>
        </dd>
        <dt className="font-bold text-ink-muted">種類</dt>
        <dd>{TASK_TYPE_LABELS[item.task.type]}</dd>
        <dt className="font-bold text-ink-muted">配点</dt>
        <dd>
          <Points value={item.task.rewardPoints} />
        </dd>
        <dt className="font-bold text-ink-muted">依頼の日時</dt>
        <dd>{formatDateTime(item.submittedAt)}</dd>
      </dl>
      {/* 自分の分の提出物も読める（承認はできない） */}
      {site && (
        <p>
          <TextLink to={`/admin/submissions/${encodeURIComponent(item.progressId)}`}>
            提出物を見る
            <span className="sr-only">（{label}）</span>
          </TextLink>
        </p>
      )}
      {mine ? (
        <p className="text-sm text-ink-muted">
          自分の分は承認できません。ほかの運営に依頼してください。
        </p>
      ) : site ? null : (
        <>
          <div className="flex flex-wrap gap-4">
            <ActionButton
              variant="outline"
              actions={actions}
              target={{
                kind: "approve",
                id: item.progressId,
                label,
                points: item.task.rewardPoints,
              }}
            >
              承認する
            </ActionButton>
            <ActionButton
              variant="outline"
              actions={actions}
              target={{ kind: "sendBack", id: item.progressId, label }}
            >
              差し戻す
            </ActionButton>
            <ActionButton
              variant="text"
              actions={actions}
              target={{ kind: "reject", id: item.progressId, label }}
            >
              非承認にする
            </ActionButton>
          </div>
          <RowConfirm ids={[item.progressId]} actions={actions} />
        </>
      )}
    </li>
  );
}

function RecentGrantRow({ item, mine, actions }: RowProps<AdminRecentGrant>) {
  const label = `${displayName(item.user)} さんの「${item.taskTitle}」`;
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <UserLink user={item.user} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">GitHub</dt>
        <dd className="break-all">{item.user.githubUsername}</dd>
        <dt className="font-bold text-ink-muted">タスク</dt>
        <dd className="break-all">
          <TextLink to={`/admin/tasks/${item.taskId}/participants`}>{item.taskTitle}</TextLink>
        </dd>
        <dt className="font-bold text-ink-muted">付けたポイント</dt>
        <dd>
          <Points value={item.points} />
        </dd>
        <dt className="font-bold text-ink-muted">承認の日時</dt>
        <dd>{formatDateTime(item.createdAt)}</dd>
      </dl>
      {mine ? (
        <p className="text-sm text-ink-muted">自分の分は取り消せません。</p>
      ) : (
        <>
          <div>
            <ActionButton
              variant="text"
              actions={actions}
              target={{
                kind: "reverse",
                id: item.entryId,
                label,
                points: item.points,
                quiz: item.submissionMethod === "quiz",
              }}
            >
              承認を取り消す
            </ActionButton>
          </div>
          <RowConfirm ids={[item.entryId]} actions={actions} />
        </>
      )}
    </li>
  );
}
