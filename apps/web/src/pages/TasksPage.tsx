import {
  LIST_LIMIT,
  type MemberTask,
  TASK_TYPE_LABELS,
  TASK_TYPES,
  type TaskType,
} from "@app/shared";
import { Link, useSearchParams } from "react-router";
import { Badge } from "../components/Badge";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { PillNav } from "../components/PillNav";
import { WeekRankingPanel } from "../components/WeekRankingPanel";
import { pointsSpeech } from "../format";
import {
  closesAtLabel,
  isSubdued,
  myStatusLabel,
  myStatusTone,
  participantLabel,
  recruitmentLabel,
  recruitmentTone,
  sortForMember,
} from "../taskDisplay";
import { fetchTasks } from "../tasksApi";
import { useLoad } from "../useLoad";

// タスク一覧（/tasks）。種類ごとに分けて並べ、上のタブで 1 つの種類に絞れる。
// 絞り込みは URL のクエリ（?type=growth）に持たせ、「戻る」や URL の共有で同じ表示に戻れるようにする。
// 満員・募集終了のタスクも開けるよう、一覧には残し、種類ごとの後ろに並べる（sortForMember）。

/** URL のクエリから絞り込む種類を読む。指定がないか、知らない値ならすべて（null） */
function typeFrom(value: string | null): TaskType | null {
  return TASK_TYPES.find((type) => type === value) ?? null;
}

/** ポイントの丸い札。成長タスクは緑、それ以外はピンク。控えめに出すタスク（isSubdued）は灰色にする */
function PointBubble({ task }: { task: MemberTask }) {
  const closed = isSubdued(task);
  const color = closed
    ? "bg-sand-200 text-ink-muted"
    : task.type === "growth"
      ? "bg-mint-100 text-mint-700"
      : "bg-pink-100 text-pink-800";
  return (
    <span
      className={`row-span-2 flex h-14 min-w-14 shrink-0 flex-col items-center justify-center rounded-2xl px-1.5 sm:row-span-1 sm:h-16 sm:min-w-16 ${color}`}
    >
      {/* 4 桁以上（最大 10000）は、札からはみ出さないよう文字を小さくする。
          数字と単位は見た目のためだけに分けているので隠し、読み上げ用の文を札の中に置く */}
      <span
        aria-hidden="true"
        className={`font-num leading-none font-bold ${
          task.rewardPoints >= 1000 ? "text-lg" : "text-xl sm:text-2xl"
        }`}
      >
        {task.rewardPoints}
      </span>
      <span aria-hidden="true" className="font-num text-xs font-semibold">
        pt
      </span>
      <span className="sr-only">{pointsSpeech(task.rewardPoints)}</span>
    </span>
  );
}

/**
 * 一覧の 1 行。行のどこを押してもタスクを開けるよう、タイトルのリンクの当たり判定を行いっぱいに広げる
 * （読み上げでは、リンクの名前はタイトルだけになる）
 */
function TaskRow({ task }: { task: MemberTask }) {
  const closed = isSubdued(task);
  return (
    <li
      className={`relative grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-2 rounded-3xl p-4 transition-shadow sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-5 sm:pr-5 ${
        closed ? "bg-sand-50" : "bg-white shadow-soft hover:shadow-lift"
      }`}
    >
      <PointBubble task={task} />
      <div className="flex min-w-0 flex-col gap-1.5">
        <Link
          to={`/tasks/${encodeURIComponent(task.id)}`}
          className={`font-bold break-all outline-none after:absolute after:inset-0 after:rounded-3xl focus-visible:after:outline-3 focus-visible:after:outline-offset-2 focus-visible:after:outline-pink-700 ${
            closed ? "text-ink-muted" : "text-ink"
          }`}
        >
          {task.title}
        </Link>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
          <Badge tone={recruitmentTone(task)}>{recruitmentLabel(task)}</Badge>
          <span>
            <span className="sr-only">参加人数: </span>
            {participantLabel(task)}
          </span>
          {/* 成長タスクは締め切りを持たないので出さない */}
          {task.type !== "growth" && <span>締め切り {closesAtLabel(task)}</span>}
        </p>
      </div>
      {/* 狭い画面では、タイトルの下の段に回す */}
      <p className="col-start-2 sm:col-start-3 sm:row-start-1">
        <span className="sr-only">あなたの状態: </span>
        <Badge tone={myStatusTone(task.myProgress)}>{myStatusLabel(task.myProgress)}</Badge>
      </p>
    </li>
  );
}

/** 1 つの種類の見出しと一覧 */
function TypeSection({ type, tasks }: { type: TaskType; tasks: MemberTask[] }) {
  const label = TASK_TYPE_LABELS[type];
  return (
    <section aria-labelledby={`tasks-${type}`} className="flex flex-col gap-3">
      <div className="flex items-baseline gap-2">
        <h2 id={`tasks-${type}`} className="text-lg font-black">
          {label}
        </h2>
        {tasks.length > 0 && <span className="text-sm text-ink-muted">{tasks.length} 件</span>}
      </div>
      {tasks.length === 0 ? (
        <p className="rounded-3xl bg-sand-50 px-5 py-4 text-ink-muted">
          {/* リアルタスクは判定方法が決まるまで作れないので、枠だけ置いておく */}
          {type === "real" ? "準備中です。" : `いまは${label}がありません。`}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** 種類の絞り込み */
function TypeFilter({ current }: { current: TaskType | null }) {
  return (
    <PillNav
      label="タスクの種類"
      items={[
        { to: "/tasks", label: "すべて", current: current === null },
        ...TASK_TYPES.map((type) => ({
          to: `/tasks?type=${type}`,
          label: TASK_TYPE_LABELS[type],
          current: current === type,
        })),
      ]}
    />
  );
}

export function TasksPage() {
  const { state, retry } = useLoad(fetchTasks);
  const [searchParams] = useSearchParams();
  const current = typeFrom(searchParams.get("type"));
  const shownTypes = current === null ? TASK_TYPES : [current];

  return (
    <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
      <div className="flex min-w-0 flex-col gap-6">
        <PageTitle title="タスク">
          取り組みたいタスクを選んでください。成果は Discord
          で提出し、運営の承認でポイントが付きます。
        </PageTitle>
        <TypeFilter current={current} />

        {state.status === "loading" && <Loading />}
        {state.status === "error" && (
          <LoadError title="タスクを読み込めませんでした" reason={state.reason} onRetry={retry} />
        )}
        {state.status === "ok" &&
          shownTypes.map((type) => (
            <TypeSection
              key={type}
              type={type}
              tasks={sortForMember(state.data.items.filter((task) => task.type === type))}
            />
          ))}
        {/* 上限で切ったときは、種類で絞り込んでいても、一覧の続きに案内を出す（一覧と一緒に描くので、後から差し込まない） */}
        {state.status === "ok" && state.data.truncated && (
          <p className="text-sm text-ink-muted">新しい {LIST_LIMIT} 件までを表示しています。</p>
        )}
      </div>
      <WeekRankingPanel />
    </div>
  );
}
