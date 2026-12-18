import {
  type AdminParticipant,
  type AdminParticipantsResponse,
  TASK_TYPE_LABELS,
  adminParticipantsResponseSchema,
} from "@app/shared";
import { useCallback } from "react";
import { useParams } from "react-router";
import { client } from "../api";
import { useMe } from "../auth";
import { Badge } from "../components/Badge";
import { Button, ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";
import { displayName } from "../format";
import { isId } from "../ids";
import {
  ActionButton,
  ActionResult,
  RowConfirm,
  type RowActions,
  UserBadge,
  formatJst,
  useAdminAction,
  useLatestLoad,
} from "./adminApproval";
import { recruitmentLabel, recruitmentTone } from "../taskDisplay";
import { NotFoundPage } from "./NotFoundPage";

// タスクごとの参加者の画面（/admin/tasks/:taskId/participants）。
// 参加中・承認待ち・完了の人を並べ、承認・非承認と、完了した人の承認の取り消しができる。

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
  if (!res.ok) throw new Error(`API が ${status} を返しました`);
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
  // 成功しても状態が変わっていても、表示はサーバーの最新に合わせる
  const { result, ...actions } = useAdminAction(reload);
  const data = state.status === "ready" ? state.data : null;

  if (state.status === "ready" && data === null) return <NotFoundPage />;

  return (
    <>
      <div>
        <ButtonLink to="/admin/submissions" variant="outline" size="sm">
          承認待ちの一覧へ
        </ButtonLink>
      </div>

      <PageTitle title={data ? `参加者: ${data.task.title}` : "参加者"}>
        このタスクに参加している人の一覧です。完了した人の承認は、ここから取り消せます。
      </PageTitle>

      <ActionResult result={result} />

      {state.status === "loading" && <p className="text-std-16N-170">読み込み中…</p>}
      {state.status === "error" && (
        <>
          <Notice kind="error" title="一覧を読み込めませんでした">
            通信の状態か、サーバーに問題がある可能性があります。少し待ってから、もう一度お試しください。
          </Notice>
          <div>
            <Button variant="outline" onClick={() => reload()}>
              もう一度読み込む
            </Button>
          </div>
        </>
      )}

      {data && (
        <>
          <Card title="タスク">
            <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
              <dt className="text-std-16B-170">種類</dt>
              <dd>{TASK_TYPE_LABELS[data.task.type]}</dd>
              <dt className="text-std-16B-170">いまの配点</dt>
              <dd>{data.task.rewardPoints} ポイント</dd>
              <dt className="text-std-16B-170">募集</dt>
              {/* メンバーのタスク詳細と同じく、満員・締め切りも反映した状態を出す */}
              <dd>
                <Badge tone={recruitmentTone(data.task)}>{recruitmentLabel(data.task)}</Badge>
              </dd>
            </dl>
          </Card>

          <Card title={`参加者（${data.participants.length} 人）`}>
            {data.participants.length === 0 ? (
              <p>参加している人はいません。</p>
            ) : (
              <ul className="flex w-full flex-col divide-y divide-solid-gray-420">
                {data.participants.map((participant) => (
                  <ParticipantRow
                    key={participant.progressId}
                    participant={participant}
                    taskTitle={data.task.title}
                    rewardPoints={data.task.rewardPoints}
                    mine={participant.user.id === me.id}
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

function ParticipantRow({
  participant,
  taskTitle,
  rewardPoints,
  mine,
  actions,
}: {
  participant: AdminParticipant;
  taskTitle: string;
  rewardPoints: number;
  mine: boolean;
  actions: RowActions;
}) {
  const label = `${displayName(participant.user)} さんの「${taskTitle}」`;
  const { grant } = participant;
  return (
    <li className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0">
      <UserBadge user={participant.user} />
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        <dt className="text-std-16B-170">状態</dt>
        <dd>{statusLabels[participant.status]}</dd>
        <dt className="text-std-16B-170">参加した日時</dt>
        <dd>{formatJst(participant.joinedAt)}</dd>
        {grant && (
          <>
            <dt className="text-std-16B-170">付けたポイント</dt>
            <dd>
              {grant.points} ポイント（{formatJst(grant.createdAt)} に承認）
            </dd>
          </>
        )}
      </dl>
      {mine ? (
        <p className="text-solid-gray-600">
          自分の分は操作できません。ほかの運営に依頼してください。
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-4">
            {participant.status === "submitted" && (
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
            {participant.status !== "completed" && (
              <ActionButton
                variant="text"
                actions={actions}
                target={{ kind: "reject", id: participant.progressId, label }}
              >
                非承認にする
              </ActionButton>
            )}
            {grant && (
              <ActionButton
                variant="text"
                actions={actions}
                target={{ kind: "reverse", id: grant.entryId, label, points: grant.points }}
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
