import { type MemberTask, TASK_TYPE_LABELS, memberTaskSchema } from "@app/shared";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useParams } from "react-router";
import { client, failureOf, type LoadFailure, responseError } from "../api";
import { useMe } from "../auth";
import { Badge } from "../components/Badge";
import { Button, ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";
import { TextLink } from "../components/TextLink";
import { UserLink } from "../components/UserLink";
import { formatPoints } from "../format";
import {
  closesAtLabel,
  type ConflictBody,
  conflictMessage,
  joinLabel,
  myStatusLabel,
  myStatusTone,
  participantLabel,
  recruitmentLabel,
  recruitmentTone,
} from "../taskDisplay";

// タスク詳細（/tasks/:taskId）。説明・作成者・募集の状態と、自分の状態に応じた操作のボタンを出す。
// 運営も同じ画面からメンバーとして参加できる。

type Load =
  | { state: "loading" }
  | { state: "not_found" }
  | { state: "error"; reason: LoadFailure }
  | { state: "ready"; task: MemberTask };

type Action = "join" | "submit" | "withdraw" | "leave";

/** 操作ごとの、結果の見出しと、成功したときに出す文。name は開発者ツールに残すログ用 */
const actionTexts: Record<Action, { name: string; done: string; failed: string; detail?: string }> =
  {
    join: {
      name: "参加",
      done: "参加しました",
      failed: "参加できませんでした",
      detail: "取り組んだ成果を Discord で提出したら、「判定をお願いする」を押してください。",
    },
    submit: {
      name: "判定の依頼",
      done: "判定をお願いしました",
      failed: "判定をお願いできませんでした",
      detail: "運営の確認をお待ちください。",
    },
    withdraw: {
      name: "取り下げ",
      done: "判定の依頼を取り下げました",
      failed: "判定の依頼を取り下げられませんでした",
    },
    leave: { name: "辞退", done: "辞退しました", failed: "辞退できませんでした" },
  };

type Result =
  | { kind: "success"; title: string; detail?: string }
  | { kind: "error"; title: string; detail: string }
  /** ログインの期限が切れていた。ほかの画面と同じく、ログインし直す案内を出す */
  | { kind: "unauthorized" };

/** 操作の API を呼ぶ。参加・辞退は /participation、判定依頼・取り下げは /participation/submission */
function callAction(action: Action, taskId: string) {
  const participation = client.api.tasks[":taskId"].participation;
  const param = { param: { taskId } };
  switch (action) {
    case "join":
      return participation.$post(param);
    case "leave":
      return participation.$delete(param);
    case "submit":
      return participation.submission.$post(param);
    case "withdraw":
      return participation.submission.$delete(param);
  }
}

/** 詳細の項目 1 つ。小さな札の中に、項目名と値を縦に置く */
function Fact({
  label,
  wide = false,
  children,
}: {
  label: string;
  /** 狭い画面で 2 列ぶんの幅を使う（日時や名前のように長くなるもの） */
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex min-w-0 flex-col gap-1 rounded-2xl bg-sand-50 px-4 py-3 ${
        wide ? "col-span-2 sm:col-span-1" : ""
      }`}
    >
      <dt className="text-xs font-bold text-ink-muted">{label}</dt>
      <dd className="min-w-0 break-all">{children}</dd>
    </div>
  );
}

/** 詳細の項目を並べる */
function TaskFacts({ task }: { task: MemberTask }) {
  return (
    <dl className="grid w-full grid-cols-2 gap-2 sm:grid-cols-3">
      <Fact label="種類">{TASK_TYPE_LABELS[task.type]}</Fact>
      <Fact label="ポイント">
        <span className="font-num text-xl font-semibold">{formatPoints(task.rewardPoints)}</span>
      </Fact>
      <Fact label="募集">
        <Badge tone={recruitmentTone(task)}>{recruitmentLabel(task)}</Badge>
      </Fact>
      <Fact label="参加人数">{participantLabel(task)}</Fact>
      {/* 成長タスクは締め切りを持たないので出さない */}
      {task.type !== "growth" && (
        <Fact label="締め切り" wide>
          {closesAtLabel(task)}
        </Fact>
      )}
      <Fact label="作成者" wide>
        {task.creator === null ? "—" : <UserLink user={task.creator} />}
      </Fact>
    </dl>
  );
}

/** 新しく参加できないときの理由 */
function cannotJoinMessage(task: MemberTask): string {
  return recruitmentLabel(task) === "満員"
    ? "満員のため、いまは参加できません。空きが出れば参加できます。"
    : "募集が終了したため、参加できません。";
}

/** 詳細を読み込み、表示する状態にする。失敗も状態として返す（例外は投げない） */
async function fetchDetail(taskId: string): Promise<Load> {
  try {
    const res = await client.api.tasks[":taskId"].$get({ param: { taskId } });
    if (res.status === 404) return { state: "not_found" };
    // 401 や 500 はルートの型に出てこないので、number に広げて見る
    const status: number = res.status;
    if (!res.ok) throw responseError(status);
    return { state: "ready", task: memberTaskSchema.parse(await res.json()) };
  } catch (e) {
    console.error("タスクを読み込めませんでした", e);
    return { state: "error", reason: failureOf(e) };
  }
}

export function TaskDetailPage() {
  const { taskId = "" } = useParams();
  // タスクが変わったら中身を作り直し、前のタスクの表示・結果・確認・実行中の状態を持ち越さない
  return <TaskDetail key={taskId} taskId={taskId} />;
}

function TaskDetail({ taskId }: { taskId: string }) {
  const me = useMe();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  /** 実行中の操作。押せないようにし、二重に送らない */
  const [running, setRunning] = useState<Action | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  /** 辞退の確認を出しているか */
  const [confirmingLeave, setConfirmingLeave] = useState(false);
  /**
   * 詳細の読み込みの世代番号。読み込みを始めるたびに増やし、最後に始めた読み込みの結果だけを表示に使う。
   * 遅れて届いた古い応答で、新しい状態を上書きしないため
   */
  const generation = useRef(0);
  /** 操作の実行中か。state は次の描画まで変わらないので、続けて押されたときの判定にはこちらを使う */
  const runningRef = useRef(false);
  /**
   * この画面がまだ表示されているか。別のタスクへ移ると作り直されるので、前の画面で走っていた操作の応答が
   * あとから届いても、読み直しや結果の表示をしないために使う
   */
  const aliveRef = useRef<{ current: boolean }>({ current: true });
  useEffect(() => {
    const alive = { current: true };
    aliveRef.current = alive;
    return () => {
      alive.current = false;
    };
  }, []);

  /** 詳細を読み直す。表示中の内容は、読み終わるまでそのまま残す。最後に始めた読み込みの結果だけを使う */
  const reload = useCallback(async () => {
    const gen = ++generation.current;
    const next = await fetchDetail(taskId);
    if (gen === generation.current) setLoad(next);
  }, [taskId]);

  // 画面を開いたとき（と、別のタスクに移ったとき）に読み込む
  useEffect(() => {
    let ignore = false;
    const gen = ++generation.current;
    void fetchDetail(taskId).then((next) => {
      if (!ignore && gen === generation.current) setLoad(next);
    });
    return () => {
      ignore = true;
    };
  }, [taskId]);

  const retry = useCallback(() => {
    setLoad({ state: "loading" });
    void reload();
  }, [reload]);

  async function run(action: Action) {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(action);
    setResult(null);
    setConfirmingLeave(false);
    const texts = actionTexts[action];
    const failed = texts.failed;
    try {
      const alive = aliveRef.current;
      const res = await callAction(action, taskId);
      // 応答を待つあいだに画面を離れていたら、何もしない
      if (!alive.current) return;
      if (res.ok) {
        // 成長タスクは「挑戦する」なので、結果の言葉もそろえる
        const growthJoin =
          action === "join" && load.state === "ready" && load.task.type === "growth";
        setResult({
          kind: "success",
          title: growthJoin ? "挑戦を始めました" : texts.done,
          detail: texts.detail,
        });
        // 応答は自分の進捗だけなので、参加人数や募集の状態も含めて詳細を読み直す。
        // 読み直しが終わるまでは操作を受け付けない（古い表示のまま、もう一度押されないように）
        await reload();
        return;
      }
      // requireUser が返す 401 は、ルートの型に出てこないので、number に広げて見る
      const status: number = res.status;
      if (status === 409) {
        const body: ConflictBody = await res.json();
        setResult({
          kind: "error",
          title: failed,
          detail: `${conflictMessage(body)}最新の状態を表示しています。`,
        });
        // 状態が画面の表示と食い違っているので、最新の状態を読み直す
        await reload();
        return;
      }
      if (status === 404) {
        // タスクが消えていれば、読み直すと「見つかりません」になる
        await reload();
        return;
      }
      if (status === 401) {
        setResult({ kind: "unauthorized" });
        return;
      }
      throw new Error(`API が ${status} を返しました`);
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error(`タスクの${texts.name}に失敗しました`, e);
      setResult({
        kind: "error",
        title: failed,
        detail: "処理に失敗しました。もう一度お試しください。",
      });
    } finally {
      runningRef.current = false;
      setRunning(null);
    }
  }

  const back = (
    <div>
      <ButtonLink to="/tasks" variant="text" size="sm" className="-ml-3">
        <span aria-hidden="true">←</span>
        タスク一覧へ戻る
      </ButtonLink>
    </div>
  );

  if (load.state === "loading") {
    return (
      <>
        {back}
        <Loading />
      </>
    );
  }
  if (load.state === "not_found") {
    return (
      <>
        {back}
        <PageTitle title="タスクが見つかりません">
          削除されたか、URL が間違っている可能性があります。
        </PageTitle>
      </>
    );
  }
  if (load.state === "error") {
    return (
      <>
        {back}
        <LoadError
          title="タスクを読み込めませんでした"
          reason={load.state === "error" ? load.reason : "failed"}
          onRetry={retry}
        />
      </>
    );
  }

  const { task } = load;
  const my = task.myProgress;
  const busy = running !== null;

  return (
    <>
      {back}
      <PageTitle title={task.title} />

      {result?.kind === "unauthorized" && (
        <LoadError title="ログインの期限が切れました" reason="unauthorized" onRetry={retry} />
      )}
      {(result?.kind === "success" || result?.kind === "error") && (
        <Notice kind={result.kind} title={result.title}>
          {result.detail}
        </Notice>
      )}

      <Card title="タスクの情報">
        <TaskFacts task={task} />
        {/* 運営には、承認・非承認をする参加者の画面への入口を出す。本当の権限チェックは API 側で行っている */}
        {me.isAdmin && (
          <TextLink to={`/admin/tasks/${encodeURIComponent(task.id)}/participants`}>
            参加者の画面を開く（運営）
          </TextLink>
        )}
      </Card>

      <Card title="説明">
        {/* 改行をそのまま見せる */}
        <p className="w-full leading-relaxed break-all whitespace-pre-wrap">{task.description}</p>
      </Card>

      <Card title="あなたの状態">
        <p>
          <Badge tone={myStatusTone(my)}>{myStatusLabel(my)}</Badge>
        </p>

        {my === null &&
          (task.recruitmentStatus === "open" ? (
            <Button onClick={() => run("join")} aria-disabled={busy}>
              {running === "join" ? "送信中…" : joinLabel(task.type)}
            </Button>
          ) : (
            <p>{cannotJoinMessage(task)}</p>
          ))}

        {my !== null && my.status !== "completed" && (
          <p>
            取り組んだ成果は Discord
            で提出してください。提出したら「判定をお願いする」を押すと、運営が確認します。
          </p>
        )}
        {my?.status === "submitted" && <p>運営の確認を待っています。</p>}
        {my?.status === "completed" && <p>運営に承認されました。お疲れさまでした。</p>}

        {(my?.status === "in_progress" || my?.status === "submitted") && (
          <div className="flex flex-wrap items-center gap-4">
            {my.status === "in_progress" ? (
              <Button onClick={() => run("submit")} aria-disabled={busy}>
                {running === "submit" ? "送信中…" : "判定をお願いする"}
              </Button>
            ) : (
              <Button variant="outline" onClick={() => run("withdraw")} aria-disabled={busy}>
                {running === "withdraw" ? "送信中…" : "判定の依頼を取り下げる"}
              </Button>
            )}
            {!confirmingLeave && (
              <Button variant="text" onClick={() => setConfirmingLeave(true)} aria-disabled={busy}>
                辞退する
              </Button>
            )}
          </div>
        )}

        {/* 辞退は戻せないので、もう一度確かめてから送る */}
        {confirmingLeave && (my?.status === "in_progress" || my?.status === "submitted") && (
          <div className="w-full">
            <Notice kind="info" title="このタスクを辞退しますか？">
              <p>辞退すると参加から外れます。募集中であれば、あとから参加し直せます。</p>
              <div className="mt-3 flex flex-wrap items-center gap-4">
                <Button variant="outline" onClick={() => run("leave")} aria-disabled={busy}>
                  {running === "leave" ? "送信中…" : "辞退を確定する"}
                </Button>
                <Button variant="text" onClick={() => setConfirmingLeave(false)}>
                  やめる
                </Button>
              </div>
            </Notice>
          </div>
        )}
      </Card>
    </>
  );
}
