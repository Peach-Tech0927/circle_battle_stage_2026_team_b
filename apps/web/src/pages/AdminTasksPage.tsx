import { LIST_LIMIT, type MemberTask, TASK_TYPE_LABELS } from "@app/shared";
import { Badge } from "../components/Badge";
import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { Points } from "../components/Points";
import {
  closesAtLabel,
  participantLabel,
  recruitmentLabel,
  recruitmentTone,
  sortForAdmin,
} from "../taskDisplay";
import { fetchTasks } from "../tasksApi";
import { useLoad } from "../useLoad";

// 運営用のタスク一覧（/admin/tasks）。タスクごとの参加者の画面と、タスクの作成・編集への入口。
// 読み込むのはメンバーのタスク一覧と同じ API（GET /api/tasks）。募集中を先、満員・募集終了を後ろに並べ（sortForAdmin）、絞り込みは付けない。
// メンバー用の「あなたの状態」とポイントの丸い札は、運営の作業には要らないので出さない。
// API は新しい LIST_LIMIT 件までを返すので、切ったときはメンバーの一覧と同じ文で知らせる。

export function AdminTasksPage() {
  const { state, retry } = useLoad(fetchTasks);

  return (
    <>
      <PageTitle title="タスク">
        タスクごとの参加者の確認と、タスクの編集ができます。募集の終了・タスクの削除・承認の取り消しは、参加者の画面から行います。
      </PageTitle>
      <div>
        <ButtonLink to="/admin/tasks/new">タスクを作成する</ButtonLink>
      </div>

      {state.status === "loading" && <Loading />}
      {/* 401 なら、ほかの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="タスクを読み込めませんでした" reason={state.reason} onRetry={retry} />
      )}

      {state.status === "ok" && (
        <Card title={`タスク（${state.data.items.length} 件）`}>
          {state.data.items.length === 0 ? (
            <p className="text-ink-muted">タスクはまだありません。</p>
          ) : (
            <ul aria-label="タスクの一覧" className="flex w-full flex-col gap-3">
              {sortForAdmin(state.data.items).map((task) => (
                <TaskRow key={task.id} task={task} />
              ))}
            </ul>
          )}
          {/* 上限で切ったときは、一覧のあとに案内を出す（一覧と一緒に描くので、後から差し込まない） */}
          {state.data.truncated && (
            <p className="text-sm text-ink-muted">新しい {LIST_LIMIT} 件までを表示しています。</p>
          )}
        </Card>
      )}
    </>
  );
}

function TaskRow({ task }: { task: MemberTask }) {
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <p className="font-bold break-all">{task.title}</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">種類</dt>
        <dd>{TASK_TYPE_LABELS[task.type]}</dd>
        <dt className="font-bold text-ink-muted">募集</dt>
        {/* メンバーの一覧と同じく、満員・締め切りも反映した状態を出す */}
        <dd>
          <Badge tone={recruitmentTone(task)}>{recruitmentLabel(task)}</Badge>
        </dd>
        <dt className="font-bold text-ink-muted">参加人数</dt>
        <dd>{participantLabel(task)}</dd>
        <dt className="font-bold text-ink-muted">配点</dt>
        <dd>
          <Points value={task.rewardPoints} />
        </dd>
        {/* 成長タスクは締め切りを持たないので出さない（メンバーの一覧と同じ決まり） */}
        {task.type !== "growth" && (
          <>
            <dt className="font-bold text-ink-muted">締め切り</dt>
            <dd>{closesAtLabel(task)}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-4">
        {/* 同じ名前のリンクが行の数だけ並ぶので、読み上げではタスク名も添えて見分けられるようにする */}
        <ButtonLink
          to={`/admin/tasks/${encodeURIComponent(task.id)}/participants`}
          variant="outline"
          size="sm"
        >
          参加者を見る<span className="sr-only">（{task.title}）</span>
        </ButtonLink>
        <ButtonLink
          to={`/admin/tasks/${encodeURIComponent(task.id)}/edit`}
          variant="outline"
          size="sm"
        >
          編集<span className="sr-only">（{task.title}）</span>
        </ButtonLink>
        {/* クイズ（#75）の行だけ、問題の編集の画面への入口を出す */}
        {task.submissionMethod === "quiz" && (
          <ButtonLink
            to={`/admin/tasks/${encodeURIComponent(task.id)}/quiz`}
            variant="outline"
            size="sm"
          >
            問題を編集<span className="sr-only">（{task.title}）</span>
          </ButtonLink>
        )}
      </div>
    </li>
  );
}
