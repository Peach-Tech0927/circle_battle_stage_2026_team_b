import {
  type MemberTask,
  type MemberTaskList,
  TASK_TYPE_LABELS,
  TASK_TYPES,
  memberTaskListSchema,
} from "@app/shared";
import { client, responseError } from "../api";
import { Badge } from "../components/Badge";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { TextLink } from "../components/TextLink";
import { formatPoints } from "../format";
import {
  closesAtLabel,
  myStatusLabel,
  myStatusTone,
  participantLabel,
  recruitmentLabel,
  recruitmentTone,
} from "../taskDisplay";
import { useLoad } from "../useLoad";

// タスク一覧（/tasks）。種類ごとに分けて並べる。満員・募集終了のタスクも開けるよう、一覧には残す。

async function fetchTasks(): Promise<MemberTaskList> {
  const res = await client.api.tasks.$get();
  if (!res.ok) throw responseError(res.status);
  return memberTaskListSchema.parse(await res.json());
}

function TaskItem({ task }: { task: MemberTask }) {
  return (
    <li className="flex flex-col gap-2 rounded-8 border border-solid-gray-420 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <TextLink
          to={`/tasks/${encodeURIComponent(task.id)}`}
          className="text-std-17B-170 break-all"
        >
          {task.title}
        </TextLink>
        <Badge tone={recruitmentTone(task)}>{recruitmentLabel(task)}</Badge>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-std-16N-170">
        <dt className="text-std-16B-170">ポイント</dt>
        <dd>{formatPoints(task.rewardPoints)}</dd>
        <dt className="text-std-16B-170">参加人数</dt>
        <dd>{participantLabel(task)}</dd>
        {/* 成長タスクは締め切りを持たないので出さない */}
        {task.type !== "growth" && (
          <>
            <dt className="text-std-16B-170">締め切り</dt>
            <dd>{closesAtLabel(task)}</dd>
          </>
        )}
        <dt className="text-std-16B-170">あなたの状態</dt>
        <dd>
          <Badge tone={myStatusTone(task.myProgress)}>{myStatusLabel(task.myProgress)}</Badge>
        </dd>
      </dl>
    </li>
  );
}

export function TasksPage() {
  const { state, retry } = useLoad(fetchTasks);

  return (
    <>
      <PageTitle title="タスク">
        取り組みたいタスクを選んでください。成果は Discord
        で提出し、運営の承認でポイントが付きます。
      </PageTitle>

      {state.status === "loading" && <Loading />}
      {state.status === "error" && (
        <LoadError title="タスクを読み込めませんでした" reason={state.reason} onRetry={retry} />
      )}
      {state.status === "ok" &&
        TASK_TYPES.map((type) => {
          const tasks = state.data.filter((task) => task.type === type);
          return (
            <Card key={type} title={TASK_TYPE_LABELS[type]}>
              {tasks.length === 0 ? (
                <p>
                  {/* リアルタスクは判定方法が決まるまで作れないので、枠だけ置いておく */}
                  {type === "real"
                    ? "準備中です。"
                    : `いまは${TASK_TYPE_LABELS[type]}がありません。`}
                </p>
              ) : (
                <ul aria-label={TASK_TYPE_LABELS[type]} className="flex w-full flex-col gap-2">
                  {tasks.map((task) => (
                    <TaskItem key={task.id} task={task} />
                  ))}
                </ul>
              )}
            </Card>
          );
        })}
    </>
  );
}
