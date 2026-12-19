import {
  type AdminParticipant,
  type AdminParticipantsResponse,
  type AdminReleasedParticipant,
  LIST_LIMIT,
  TASK_TYPE_LABELS,
  adminParticipantsResponseSchema,
} from "@app/shared";
import { useCallback } from "react";
import { useNavigate, useParams } from "react-router";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { ActionResult } from "../components/ActionResult";
import { Badge } from "../components/Badge";
import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { Points } from "../components/Points";
import { TextLink } from "../components/TextLink";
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
import { recruitmentLabel, recruitmentTone } from "../taskDisplay";
import { NotFoundPage } from "./NotFoundPage";

// タスクごとの参加者の画面（/admin/tasks/:taskId/participants）。
// 参加中・承認待ち・完了の人を並べ、承認・非承認と、完了した人の承認の取り消しができる。
// サイトで提出するタスク（#75）では、承認待ち・完了の行に提出物の詳細の画面へのリンクを出し、承認はそちらで行う。
// タスクそのものの編集への入口と、募集の終了・再開、削除もここに置く（#78）。

const statusLabels: Record<AdminParticipant["status"], string> = {
  in_progress: "参加中",
  submitted: "承認待ち",
  completed: "完了",
};

/** タスクがなければ null（404） */
async function fetchParticipants(taskId: string): Promise<AdminParticipantsResponse | null> {
  const res = await client.api.admin.tasks[":taskId"].participants.$get({ param: { taskId } });
  // 404 で null に絞ったあとは型の上で失敗の状態が残らないので、number に広げて見る
  const status: number = res.status;
  if (status === 404) return null;
  if (!res.ok) throw responseError(status);
  return adminParticipantsResponseSchema.parse(await res.json());
}

export function AdminParticipantsPage() {
  const { taskId = "" } = useParams();
  // ID の形でなければ、そのタスクはない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(taskId)) return <NotFoundPage />;
  // 別のタスクへ移ったときに前のタスクの一覧や結果を残さないよう、タスクごとに作り直す
  return <Participants key={taskId} taskId={taskId} />;
}

function Participants({ taskId }: { taskId: string }) {
  const fetcher = useCallback(() => fetchParticipants(taskId), [taskId]);
  const { state, reload } = useLatestLoad(fetcher);
  const me = useMe();
  const navigate = useNavigate();
  const { result, ...actions } = useAdminAction((target, ok) => {
    // タスクを消したら、この画面で見せるものがなくなるので一覧へ移る
    if (ok && target.kind === "deleteTask") return void navigate("/admin/tasks");
    // 成功しても状態が変わっていても、表示はサーバーの最新に合わせる。終わるまで次の操作は受け付けない
    return reload();
  });
  const data = state.status === "ready" ? state.data : null;

  if (state.status === "ready" && data === null) return <NotFoundPage />;

  return (
    <>
      <div>
        <ButtonLink to="/admin/tasks" variant="text" size="sm" className="-ml-3">
          <span aria-hidden="true">←</span>
          タスクの一覧へ
        </ButtonLink>
      </div>

      <PageTitle title={data ? `参加者: ${data.task.title}` : "参加者"}>
        このタスクに参加している人の一覧です。完了した人の承認は、ここから取り消せます。
      </PageTitle>

      <ActionResult result={result} />

      {state.status === "loading" && <Loading />}
      {/* 401 なら、メンバーの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="一覧を読み込めませんでした" reason={state.reason} onRetry={reload} />
      )}

      {data && (
        <>
          <Card title="タスク">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
              <dt className="font-bold text-ink-muted">種類</dt>
              <dd>{TASK_TYPE_LABELS[data.task.type]}</dd>
              <dt className="font-bold text-ink-muted">いまの配点</dt>
              <dd>
                <Points value={data.task.rewardPoints} />
              </dd>
              <dt className="font-bold text-ink-muted">募集</dt>
              {/* メンバーのタスク詳細と同じく、満員・締め切りも反映した状態を出す */}
              <dd>
                <Badge tone={recruitmentTone(data.task)}>{recruitmentLabel(data.task)}</Badge>
              </dd>
              <dt className="font-bold text-ink-muted">説明</dt>
              <dd className="break-all whitespace-pre-wrap">{data.task.description}</dd>
            </dl>
            <TaskActions task={data.task} actions={actions} />
          </Card>

          <Card title={`参加者（${data.participants.length} 人）`}>
            {data.participants.length === 0 ? (
              <p className="text-ink-muted">参加している人はいません。</p>
            ) : (
              <ul className="flex w-full flex-col gap-3">
                {data.participants.map((participant) => (
                  <ParticipantRow
                    key={participant.progressId}
                    participant={participant}
                    taskTitle={data.task.title}
                    rewardPoints={data.task.rewardPoints}
                    site={data.task.submissionMethod === "site"}
                    quiz={data.task.submissionMethod === "quiz"}
                    mine={participant.user.id === me.id}
                    actions={actions}
                  />
                ))}
              </ul>
            )}
            {data.truncated && (
              <p className="text-sm text-ink-muted">
                参加順に {LIST_LIMIT} 人までを表示しています。
              </p>
            )}
          </Card>

          <Card title={`外れた記録（${data.released.length} 件）`}>
            <p className="text-sm text-ink-muted">
              辞退した人と、運営が外した人の記録です。運営が外したものには、非承認・参加から外す・メンバーの無効化があります。
            </p>
            {data.released.length === 0 ? (
              <p className="text-ink-muted">外れた人はいません。</p>
            ) : (
              <ul className="flex w-full flex-col gap-3">
                {data.released.map((item) => (
                  <ReleasedRow key={item.progressId} item={item} />
                ))}
              </ul>
            )}
            {data.releasedTruncated && (
              <p className="text-sm text-ink-muted">新しい {LIST_LIMIT} 件までを表示しています。</p>
            )}
          </Card>
        </>
      )}
    </>
  );
}

/** タスクそのものへの操作。手動で終了しているかどうか（status）で、「終了する」と「再開する」を出し分ける */
function TaskActions({
  task,
  actions,
}: {
  task: AdminParticipantsResponse["task"];
  actions: RowActions;
}) {
  const label = `「${task.title}」`;
  return (
    <>
      {/* 「再開する」を押しても満員・募集終了のままに見える理由と、次にすること。読み直した最新の状態から決める */}
      {task.status === "open" && task.closedReasons.length > 0 && (
        <p className="text-sm text-ink-muted">
          {task.closedReasons.includes("deadline_passed")
            ? "締め切りを過ぎているため、新しく参加できません。受け付けるには、「編集」で締め切りを変えてください。"
            : "定員に達しているため、新しく参加できません。受け付けるには、「編集」で定員を増やしてください。"}
        </p>
      )}
      <div className="flex flex-wrap gap-4">
        <ButtonLink
          to={`/admin/tasks/${encodeURIComponent(task.id)}/edit`}
          variant="outline"
          size="sm"
        >
          編集<span className="sr-only">（{label}）</span>
        </ButtonLink>
        {task.status === "open" ? (
          <ActionButton
            variant="outline"
            actions={actions}
            sendingLabel="募集を終了中…"
            target={{ kind: "closeTask", id: task.id, label }}
          >
            募集を終了する
          </ActionButton>
        ) : (
          <ActionButton
            variant="outline"
            actions={actions}
            sendingLabel="募集を再開中…"
            target={{ kind: "reopenTask", id: task.id, label }}
          >
            募集を再開する
          </ActionButton>
        )}
        <ActionButton
          variant="text"
          actions={actions}
          target={{ kind: "deleteTask", id: task.id, label }}
        >
          削除する
        </ActionButton>
      </div>
      <RowConfirm ids={[task.id]} actions={actions} />
    </>
  );
}

/** 外れた参加 1 件（#78）。理由は、運営が外したときに書けるものなので、辞退では欄ごと出さない */
function ReleasedRow({ item }: { item: AdminReleasedParticipant }) {
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <UserLink user={item.user} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">GitHub</dt>
        <dd className="break-all">{item.user.githubUsername}</dd>
        <dt className="font-bold text-ink-muted">外れ方</dt>
        <dd>{item.releasedReason === "member" ? "本人が辞退" : "運営が外した"}</dd>
        <dt className="font-bold text-ink-muted">参加した日時</dt>
        <dd>{formatDateTime(item.joinedAt)}</dd>
        <dt className="font-bold text-ink-muted">外れた日時</dt>
        <dd>{formatDateTime(item.releasedAt)}</dd>
        {item.releasedReason === "admin" && (
          <>
            <dt className="font-bold text-ink-muted">伝えた理由</dt>
            <dd className="break-all whitespace-pre-wrap">{item.note ?? "なし"}</dd>
          </>
        )}
      </dl>
    </li>
  );
}

function ParticipantRow({
  participant,
  taskTitle,
  rewardPoints,
  site,
  quiz,
  mine,
  actions,
}: {
  participant: AdminParticipant;
  taskTitle: string;
  rewardPoints: number;
  /** サイトで提出するタスクか。承認待ちの承認は、内容を読める提出物の詳細の画面で行う */
  site: boolean;
  /** クイズのタスクか（#75）。回答した回数を出し、承認の取り消しでは参加中に戻ることを伝える */
  quiz: boolean;
  mine: boolean;
  actions: RowActions;
}) {
  const label = `${displayName(participant.user)} さんの「${taskTitle}」`;
  const { grant, lastReturn } = participant;
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <UserLink user={participant.user} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">GitHub</dt>
        <dd className="break-all">{participant.user.githubUsername}</dd>
        <dt className="font-bold text-ink-muted">状態</dt>
        <dd>{statusLabels[participant.status]}</dd>
        <dt className="font-bold text-ink-muted">参加した日時</dt>
        <dd>{formatDateTime(participant.joinedAt)}</dd>
        {lastReturn && (
          <>
            <dt className="font-bold text-ink-muted">最後の差し戻し</dt>
            <dd>
              {formatDateTime(lastReturn.returnedAt)}
              <span className="block break-all whitespace-pre-wrap">{lastReturn.note}</span>
            </dd>
          </>
        )}
        {quiz && (
          <>
            <dt className="font-bold text-ink-muted">回答</dt>
            <dd>{participant.quizAttemptCount} 回</dd>
          </>
        )}
        {grant && (
          <>
            <dt className="font-bold text-ink-muted">付けたポイント</dt>
            <dd>
              <Points value={grant.points} />（{formatDateTime(grant.createdAt)} に承認）
            </dd>
          </>
        )}
      </dl>
      {/* 取り下げて参加中に戻った内容は運営に見せないので、承認待ちと完了のときだけ出す */}
      {participant.hasSubmission &&
        (participant.status === "submitted" || participant.status === "completed") && (
          <p>
            <TextLink to={`/admin/submissions/${encodeURIComponent(participant.progressId)}`}>
              提出物を見る
              <span className="sr-only">（{label}）</span>
            </TextLink>
          </p>
        )}
      {mine ? (
        <p className="text-sm text-ink-muted">
          自分の分は操作できません。ほかの運営に依頼してください。
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-4">
            {participant.status === "submitted" && !site && (
              <ActionButton
                variant="outline"
                actions={actions}
                target={{
                  kind: "approve",
                  id: participant.progressId,
                  label,
                  points: rewardPoints,
                }}
              >
                承認する
              </ActionButton>
            )}
            {participant.status === "submitted" && (
              <ActionButton
                variant="outline"
                actions={actions}
                target={{ kind: "sendBack", id: participant.progressId, label }}
              >
                差し戻す
              </ActionButton>
            )}
            {/* 承認待ちの人には「非承認」、判定の依頼が来ていない参加中の人には「参加から外す」と出す（呼ぶ API は同じ） */}
            {participant.status === "submitted" && (
              <ActionButton
                variant="text"
                actions={actions}
                target={{ kind: "reject", id: participant.progressId, label }}
              >
                非承認にする
              </ActionButton>
            )}
            {participant.status === "in_progress" && (
              <ActionButton
                variant="text"
                actions={actions}
                target={{ kind: "reject", id: participant.progressId, label, wording: "remove" }}
              >
                参加から外す
              </ActionButton>
            )}
            {grant && (
              <ActionButton
                variant="text"
                actions={actions}
                target={{ kind: "reverse", id: grant.entryId, label, points: grant.points, quiz }}
              >
                承認を取り消す
              </ActionButton>
            )}
          </div>
          <RowConfirm
            ids={grant ? [participant.progressId, grant.entryId] : [participant.progressId]}
            actions={actions}
          />
        </>
      )}
    </li>
  );
}
