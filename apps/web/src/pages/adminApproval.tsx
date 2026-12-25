import {
  type AdminMemberError,
  ENCOUNTER_POINTS,
  RELEASED_NOTE_MAX,
  adminApproveResponseSchema,
  adminReverseResponseSchema,
  adminEncounterCancelResponseSchema,
  adminEncounterGrantResponseSchema,
  adminRejectBodySchema,
  adminReturnBodySchema,
} from "@app/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { client, failureOf, type LoadFailure, RATE_LIMITED_MESSAGE } from "../api";
import type { ActionResultValue } from "../components/ActionResult";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { borderFor, inputClass } from "../components/formStyles";
import { RemainingCount } from "../components/RemainingCount";
import { formatPoints, formatSignedPoints } from "../format";
import { usePendingSubmissions } from "../pendingSubmissions";

// 運営画面（承認画面 AdminSubmissionsPage、参加者の画面 AdminParticipantsPage、メンバーの画面 AdminMembersPage、
// デバイスの画面 AdminDevicesPage、出会いの画面 AdminEncountersPage）で共通の道具。
// 承認・差し戻し・非承認・取り消し・メンバーの無効化と解除・運営にする操作と外す操作・タスクの募集の終了と再開と削除・デバイスの無効化と有効化・
// 出会いの付与と取り消しの呼び出しと結果の文、読み直しの世代管理をまとめる。
// 結果の表示（ActionResult）と確認（ConfirmAction）、日時とポイントの書き方（format.ts）、名前（UserLink）は、メンバーの画面と共通のものを使う。

/**
 * 一覧を読み、reload で読み直す。読み直しのたびに前の読み込みの結果を捨てる（effect の後片付けで ignore を立てる）。
 * 操作のたびに読み直すので、先に始めた読み直しの応答があとから届いて、新しい状態を上書きしないようにするため。
 * 読み直しの間は、前に読んだ一覧を出したままにする（ちらつかせない。押したボタンのフォーカスも残す）。
 * この点が useLoad（読み直しのあいだは「読み込み中」に戻る）と違うので、運営画面ではこちらを使う。
 * 失敗の理由は useLoad と同じく failureOf で分け、401 なら LoadError がログインし直す案内を出せるようにする
 */
export function useLatestLoad<T>(fetcher: () => Promise<T>) {
  const [state, setState] = useState<
    { status: "loading" } | { status: "error"; reason: LoadFailure } | { status: "ready"; data: T }
  >({ status: "loading" });
  /** 数字を変えると、下の useEffect がもう一度動いて読み直す */
  const [reloadCount, setReloadCount] = useState(0);
  /** reload() を呼んだ側へ、読み直しが終わったことを伝える関数 */
  const waiting = useRef<(() => void)[]>([]);

  useEffect(() => {
    let ignore = false;
    fetcher()
      .then((data) => {
        if (!ignore) setState({ status: "ready", data });
      })
      .catch((e: unknown) => {
        console.error("一覧を読み込めませんでした", e);
        if (!ignore) setState({ status: "error", reason: failureOf(e) });
      })
      .finally(() => {
        // 途中でもう一度読み直したときは、最後の読み込みが終わるまで待たせる
        if (!ignore) for (const done of waiting.current.splice(0)) done();
      });
    return () => {
      ignore = true;
    };
  }, [fetcher, reloadCount]);

  // 失敗の表示からやり直すときは「読み込み中」に戻す（失敗のままだと、押しても何も変わらないように見える）。
  // 一覧が出ているあいだの読み直し（操作のあと）は、今までどおり一覧を残す
  // 返す Promise は、成功でも失敗でも、読み直しが終わったら解決する
  const reload = useCallback(() => {
    setState((current) => (current.status === "error" ? { status: "loading" } : current));
    setReloadCount((n) => n + 1);
    return new Promise<void>((resolve) => waiting.current.push(resolve));
  }, []);

  return { state, setState, reload };
}

export type ActionKind =
  | "approve"
  | "sendBack"
  | "reject"
  | "reverse"
  | "disable"
  | "enable"
  | "grantAdmin"
  | "revokeAdmin"
  | "closeTask"
  | "reopenTask"
  | "deleteTask"
  | "disableDevice"
  | "enableDevice"
  | "cancelEncounter"
  | "grantEncounters";

/**
 * 操作の対象。label は結果の文に使う（例: 「◯◯ さんの『タスク名』」、メンバーの操作では「◯◯ さん」、
 * タスクの操作では「「タスク名」」、デバイスでは「『名前』」、出会いでは「◯◯ さんと △△ さんの出会い」）。
 * points は、出会いの取り消しでは「付与済みなら 1 人あたりに戻す点数」（未付与なら省く）。
 * count は、出会いの付与では確認のときは未付与の件数、結果のときは付けた件数。
 * wording が "remove" のときは、非承認（reject）を「参加から外す」という言葉で出す。
 * 判定の依頼が来ていない参加中の人に「非承認」と言うと、何を判定したのか分かりにくいため。呼ぶ API は非承認と同じ
 */
export type ActionTarget = {
  kind: ActionKind;
  id: string;
  label: string;
  points?: number;
  count?: number;
  wording?: "remove";
  /**
   * 承認で送る、運営が見ていた提出物の版（#75。サイトで提出するタスクの詳細の画面から承認するとき）。
   * ほかの承認では省き、本文を空（{}）で送る
   */
  submissionRevision?: number;
  /**
   * 承認の取り消しの対象がクイズ（#75）の付与か。クイズは取り消すと参加中に戻る（承認待ちではない）ので、確認の文を変える。
   * 分からないとき（最近の承認の一覧）は省き、結果の文は応答の戻し先（status）で決める
   */
  quiz?: boolean;
  /** 運営から外す相手が、無効な人か。無効な人はメンバーとしても使えないので、確認の文を変える */
  memberDisabled?: boolean;
  /** 承認の取り消しの結果で、進捗を戻した先（応答の status）。結果の文に使う */
  revertedTo?: "submitted" | "in_progress";
};

/** 出会いの付与は 1 件ずつの操作ではないので、行の ID の代わりにこの値を使う（確認を出す場所を見分けるため） */
export const GRANT_ENCOUNTERS_ID = "grant-encounters";

/** 参加から外す（参加中の人への非承認）か */
const isRemove = (target: ActionTarget) => target.kind === "reject" && target.wording === "remove";

const successTitles: Record<ActionKind, string> = {
  approve: "承認しました",
  sendBack: "差し戻しました",
  reject: "非承認にしました",
  reverse: "承認を取り消しました",
  disable: "無効にしました",
  enable: "有効に戻しました",
  grantAdmin: "運営にしました",
  revokeAdmin: "運営から外しました",
  closeTask: "募集を終了しました",
  reopenTask: "募集を再開しました",
  deleteTask: "タスクを削除しました",
  disableDevice: "デバイスを無効にしました",
  enableDevice: "デバイスを有効に戻しました",
  cancelEncounter: "出会いを取り消しました",
  grantEncounters: "ポイントを付けました",
};

function successTitle(target: ActionTarget): string {
  if (isRemove(target)) return "参加から外しました";
  // 別の運営が先に押していたなどで、付けるものがなかった
  if (target.kind === "grantEncounters" && target.count === 0) {
    return "付与する出会いはありませんでした";
  }
  return successTitles[target.kind];
}

function successMessage(target: ActionTarget): string | undefined {
  if (isRemove(target)) return `${target.label}を参加から外しました。`;
  if (target.kind === "disableDevice") {
    return `${target.label}を無効にしました。このデバイスからの記録は入らず、相手のデバイスとしても数えません。`;
  }
  if (target.kind === "enableDevice") return `${target.label}を有効に戻しました。`;
  if (target.kind === "cancelEncounter") {
    const points =
      target.points === undefined ? "" : `2 人から ${target.points} ポイントずつ戻しました。`;
    return `${target.label}を取り消しました。${points}`;
  }
  if (target.kind === "grantEncounters") {
    const count = target.count ?? 0;
    if (count === 0) return "ほかの運営が先に付けた可能性があります。最新の一覧を表示しています。";
    return `${count} 件の出会いに、${count * 2} 人分のポイントを付けました。`;
  }
  if (target.kind === "approve") {
    const points = target.points === undefined ? "" : `（${formatSignedPoints(target.points)}）`;
    return `${target.label}を承認しました${points}。`;
  }
  if (target.kind === "sendBack") {
    return `${target.label}を差し戻し、参加中に戻しました。直してほしい点は、本人の画面に表示されます。`;
  }
  if (target.kind === "reject") return `${target.label}を非承認にしました。`;
  if (target.kind === "disable") {
    return `${target.label}を無効にしました。ログイン中のセッションを切り、参加中・承認待ちのタスクから外しました。`;
  }
  if (target.kind === "enable")
    return `${target.label}を有効に戻しました。次からログインできます。`;
  if (target.kind === "grantAdmin") {
    return `${target.label}を運営にしました。本人には、お知らせで伝わります。`;
  }
  if (target.kind === "revokeAdmin") return `${target.label}を運営から外しました。`;
  if (target.revertedTo === "in_progress") {
    return `${target.label}の承認を取り消し、参加中に戻しました。`;
  }
  if (target.kind === "closeTask") {
    return `${target.label}の募集を終了しました。参加している人は、続けて判定をお願いできます。`;
  }
  if (target.kind === "reopenTask") return `${target.label}の募集を再開しました。`;
  if (target.kind === "deleteTask") return `${target.label}を削除しました。`;
  return `${target.label}の承認を取り消し、承認待ちに戻しました。`;
}

const failureTitles: Record<ActionKind, string> = {
  approve: "承認できませんでした",
  sendBack: "差し戻せませんでした",
  reject: "非承認にできませんでした",
  reverse: "承認を取り消せませんでした",
  disable: "無効にできませんでした",
  enable: "有効に戻せませんでした",
  grantAdmin: "運営にできませんでした",
  revokeAdmin: "運営から外せませんでした",
  closeTask: "募集を終了できませんでした",
  reopenTask: "募集を再開できませんでした",
  deleteTask: "タスクを削除できませんでした",
  disableDevice: "デバイスを無効にできませんでした",
  enableDevice: "デバイスを有効に戻せませんでした",
  cancelEncounter: "出会いを取り消せませんでした",
  grantEncounters: "ポイントを付けられませんでした",
};

function failureTitle(target: ActionTarget): string {
  return isRemove(target) ? "参加から外せませんでした" : failureTitles[target.kind];
}

/** API が返した error を、利用者に伝える文にする */
function failureMessage(status: number, error: string | undefined): string {
  switch (error) {
    case "own_progress":
      return "自分の分は操作できません。ほかの運営に依頼してください。";
    case "invalid_state":
      return "ほかの運営が先に操作したなどで、状態が変わっています。最新の一覧を読み込み直しました。";
    case "already_granted":
      return "このメンバーは、このタスクのポイントをすでに受け取っています。最新の一覧を読み込み直しました。";
    case "already_reversed":
      return "この承認はすでに取り消されています。最新の一覧を読み込み直しました。";
    case "not_reversible":
      return "この記録は取り消せません。";
    case "cannot_disable_self":
      return "自分自身は無効にできません。";
    case "already_disabled":
      return "ほかの運営が先に無効にしています。最新の一覧を読み込み直しました。";
    case "not_disabled":
      return "ほかの運営が先に有効に戻しています。最新の一覧を読み込み直しました。";
    case "cannot_disable_configured_admin":
      return "この人はサーバーの設定で運営に決まっているので、無効にできません。最新の一覧を読み込み直しました。";
    case "already_admin":
      return "この人はすでに運営になっています。最新の一覧を読み込み直しました。";
    case "member_disabled":
      return "無効な人は運営にできません。先に有効に戻してください。最新の一覧を読み込み直しました。";
    case "cannot_revoke_self":
      return "自分自身は運営から外せません。最新の一覧を読み込み直しました。";
    case "cannot_revoke_configured_admin":
      return "この人はサーバーの設定で運営に決まっているので、運営から外せません。最新の一覧を読み込み直しました。";
    case "not_admin":
      return "この人はすでに運営ではありません。最新の一覧を読み込み直しました。";
    case "submission_changed":
      return "メンバーが提出した内容を直しました。最新の内容を読み込み直したので、確かめてから承認してください。";
    case "has_point_entries":
      return "ポイントの記録があるため削除できません。代わりに、募集を終了してください。";
    case "edit_conflict":
      return "ほかの運営が同時に編集しました。もう一度お試しください。";
    case "already_cancelled":
      return "この出会いはすでに取り消されています。最新の一覧を読み込み直しました。";
    case "invalid_input":
      // 差し戻し・非承認の理由は送る前に同じスキーマで確かめているので、ふつうは出ない
      return "メンバーに伝える理由を受け付けられませんでした。理由を見直して、もう一度お試しください。";
  }
  if (status === 429) return RATE_LIMITED_MESSAGE;
  if (status === 404) return "対象が見つかりませんでした。最新の一覧を読み込み直しました。";
  if (status === 403) return "この操作は運営のみ利用できます。";
  return "処理に失敗しました。もう一度お試しください。";
}

/**
 * 400 のうち、一覧を読み直すもの。画面はこれらの操作のボタンを出さないので、断られたのは手元の一覧が古いとき
 * （一覧を開いたあとに、サーバーの設定が変わったなど）
 */
const STALE_LIST_ERRORS: readonly (string | undefined)[] = [
  "cannot_disable_configured_admin",
  "cannot_revoke_self",
  "cannot_revoke_configured_admin",
] satisfies AdminMemberError[];

/**
 * 操作の API を呼ぶ。reason は差し戻し・非承認でメンバーに伝える理由（整えたあとの値。非承認では、なければ null）。
 * 承認の本文は任意だが、RPC（hc）の型の上では json が要るので、版がなければ {} を送る（API は本文なしと同じに扱う）
 */
function callApi(target: ActionTarget, reason: string | null) {
  const { kind, id, submissionRevision } = target;
  switch (kind) {
    case "approve":
      return client.api.admin.progress[":progressId"].approve.$post({
        param: { progressId: id },
        json: submissionRevision === undefined ? {} : { submissionRevision },
      });
    case "sendBack":
      return client.api.admin.progress[":progressId"].return.$post({
        param: { progressId: id },
        json: { reason: reason ?? "" },
      });
    case "reject":
      return client.api.admin.progress[":progressId"].reject.$post({
        param: { progressId: id },
        json: { reason },
      });
    case "reverse":
      return client.api.admin["point-entries"][":entryId"].reverse.$post({
        param: { entryId: id },
      });
    case "disable":
      return client.api.admin.members[":userId"].disable.$post({ param: { userId: id } });
    case "enable":
      return client.api.admin.members[":userId"].enable.$post({ param: { userId: id } });
    case "grantAdmin":
      return client.api.admin.members[":userId"]["grant-admin"].$post({ param: { userId: id } });
    case "revokeAdmin":
      return client.api.admin.members[":userId"]["revoke-admin"].$post({ param: { userId: id } });
    case "closeTask":
    case "reopenTask":
      return client.api.admin.tasks[":taskId"].$patch({
        param: { taskId: id },
        json: { status: kind === "closeTask" ? "closed" : "open" },
      });
    case "deleteTask":
      return client.api.admin.tasks[":taskId"].$delete({ param: { taskId: id } });
    case "disableDevice":
      return client.api.admin.devices[":deviceId"].disable.$post({ param: { deviceId: id } });
    case "enableDevice":
      return client.api.admin.devices[":deviceId"].enable.$post({ param: { deviceId: id } });
    case "cancelEncounter":
      return client.api.admin.encounters[":encounterId"].cancel.$post({
        param: { encounterId: id },
      });
    case "grantEncounters":
      return client.api.admin.encounters.grant.$post();
  }
}

/**
 * 確認を挟む操作の、問いかけ・補足・確定ボタンの文。
 * 承認・メンバーの解除・募集の終了と再開・デバイスを有効に戻す は、あとで取り消せるので確認しない。
 * メンバーの無効化・非承認・承認の取り消し・タスクの削除・出会いの取り消しの 5 つは、運営の画面からは元に戻せないか、
 * 戻しても元どおりにならないので、確定ボタンを赤くする（danger）。
 * 運営にする・運営から外すは、あとで戻せるので赤くしない。使える画面が大きく変わるので、押し間違えないよう確認は挟む。
 * 差し戻しは参加が続き、本人がまた依頼できるので赤くしない。確認を開くのは、直してほしい点を書いてもらうため。
 * 補足には、元に戻せるかどうかを書く
 */
function confirmTexts(target: ActionTarget) {
  if (target.kind === "deleteTask") {
    return {
      question: `${target.label}を削除しますか？`,
      detail:
        "参加中・承認待ちの参加と、このタスクのお知らせも消えます。元に戻せません。新しい参加を止めるだけなら、募集を終了してください。",
      confirmLabel: "削除を確定する",
      danger: true,
    };
  }
  if (target.kind === "disableDevice") {
    return {
      question: `${target.label}を無効にしますか？`,
      detail:
        "無効にすると、このデバイスからの記録は入らず、相手のデバイスとしても数えません。持ち主の割り当ては残ります。あとで有効に戻せます。",
      confirmLabel: "無効化を確定する",
    };
  }
  if (target.kind === "cancelEncounter") {
    return {
      question: `${target.label}を取り消しますか？`,
      detail:
        target.points === undefined
          ? "まだポイントを付けていないので、ポイントは動きません。取り消しは元に戻せません。"
          : `ポイントを付けてあるので、2 人から ${target.points} ポイントずつ戻します。取り消しは元に戻せません。`,
      confirmLabel: "取り消しを確定する",
      danger: true,
    };
  }
  if (target.kind === "grantEncounters") {
    return {
      question: `まだポイントを付けていない出会い ${target.count ?? 0} 件に、ポイントを付けますか？`,
      detail: `1 件につき、2 人に ${ENCOUNTER_POINTS} ポイントずつ付きます。`,
      confirmLabel: "付与を確定する",
    };
  }
  if (target.kind === "disable") {
    return {
      question: `${target.label}を無効にしますか？`,
      detail:
        "ログイン中のセッションは切れ、参加中・承認待ちのタスクから外れます。獲得済みのポイントは残ります。有効に戻しても、外れたタスクは戻りません。",
      confirmLabel: "無効化を確定する",
      danger: true,
    };
  }
  if (target.kind === "grantAdmin") {
    return {
      question: `${target.label}を運営にしますか？`,
      detail:
        "タスクの作成、提出物の承認、メンバーの管理など、運営の画面のすべてを使えるようになります。",
      confirmLabel: "運営にする",
    };
  }
  if (target.kind === "revokeAdmin") {
    return {
      question: `${target.label}を運営から外しますか？`,
      detail: `運営の画面を使えなくなります。${
        target.memberDisabled ? "" : "メンバーとしては今までどおり使えます。"
      }`,
      confirmLabel: "運営から外す",
    };
  }
  if (target.kind === "sendBack") {
    return {
      question: `${target.label}を差し戻しますか？`,
      detail:
        "参加中に戻ります。参加は続くので、満員や締め切り後でも、直してからもう一度判定をお願いできます。",
      confirmLabel: "差し戻しを確定する",
      danger: false,
    };
  }
  if (target.kind === "reject") {
    const remove = isRemove(target);
    return {
      question: remove
        ? `${target.label}を参加から外しますか？`
        : `${target.label}を非承認にしますか？`,
      // 非承認の進捗は外れ（released）になり、運営の API では戻せない。メンバーは募集中なら参加し直せる
      detail: `参加が取り消されます。運営からは元に戻せません。続けるにはメンバーが参加し直す必要があり、満員や締め切り後だと参加し直せません。${
        remove ? "" : "直して出し直してもらうときは、「差し戻す」を使ってください。"
      }`,
      confirmLabel: remove ? "参加から外す" : "非承認を確定する",
      danger: true,
    };
  }
  if (target.kind === "reverse") {
    const points = target.points === undefined ? "" : `${formatPoints(target.points)} を差し引き、`;
    return {
      question: `${target.label}の承認を取り消しますか？`,
      // 取り消すと承認待ちに戻るので、もう一度承認できる（そのときの配点で付け直す）。
      // クイズ（#75）は参加中に戻り、メンバーがもう一度全問正解すると付き直す
      detail: target.quiz
        ? `${points}参加中に戻します。メンバーがもう一度全問正解すれば、ポイントが付き直します。`
        : `${points}承認待ちに戻します。もう一度承認すれば、ポイントを付け直せます。`,
      confirmLabel: "取り消しを確定する",
      danger: true,
    };
  }
  return null;
}

/** 確認を開いている操作。どのボタンから開いたかを控え、やめたときにそこへフォーカスを戻す（ConfirmAction が戻す） */
type Confirming = { target: ActionTarget; opener: HTMLElement | null };

/**
 * 承認・非承認・取り消しを行う。非承認と取り消しは、押した行の中に確認を出してから送る。
 * 確認を開いているあいだと応答を待つあいだは、ほかの操作を受け付けない（locked）。
 * onDone は、成功したときと、状態が変わっていた（409・404 と、STALE_LIST_ERRORS の 400）ときに呼ばれる。画面はそこで一覧を読み直す。
 * 成功したときは、応答の本文（JSON）も渡す（出会いの取り消しは、取り消したあとの出会いを返すので、画面がその行に反映する）。
 * onDone が Promise を返したら、それが終わるまでほかの操作を受け付けない（古い状態のボタンをもう一度押せないように）
 */
export function useAdminAction(
  onDone: (target: ActionTarget, ok: boolean, body?: unknown) => void | Promise<void>,
) {
  // 承認待ちの件数は同じページのままでは取り直されないので、操作のあとに取り直す（ナビの数字を古いままにしない）
  const { refresh: refreshPendingSubmissions } = usePendingSubmissions();
  const [busy, setBusy] = useState(false);
  /** 応答を待っている操作。結果が出たら null（読み直しを待つあいだは、busy だけが残る） */
  const [sending, setSending] = useState<ActionTarget | null>(null);
  const [result, setResult] = useState<ActionResultValue | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  // 同じ描画のうちに 2 回押されても止められるよう、state ではなく ref で見る
  const pending = useRef(false);

  async function send(target: ActionTarget, reason: string | null = null) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setSending(target);
    setResult(null);
    /** 結果を出す。確認を開いたまま待っていたなら閉じる（フォーカスは ActionResult へ移る） */
    const finish = (value: ActionResultValue) => {
      setResult(value);
      setSending(null);
      setConfirming(null);
    };
    try {
      const res = await callApi(target, reason);
      if (res.ok) {
        const body: unknown = await res.json().catch(() => null);
        // 承認で付いた点数は、一覧を読んだ時点ではなく承認した時点の配点なので、応答の値を出す。
        // 出会いの取り消しも、確認を開いた時点ではなく、応答の出会いが付与済みだったか（grantedAt）で戻した点数を決める
        const points =
          target.kind === "approve"
            ? adminApproveResponseSchema.parse(body).entry.points
            : target.kind === "cancelEncounter"
              ? adminEncounterCancelResponseSchema.parse(body).encounter.grantedAt === null
                ? undefined
                : ENCOUNTER_POINTS
              : target.points;
        // 出会いの付与は、確認を開いた時点の件数ではなく、実際に付けた件数を出す（ほかの運営が先に押していることがある）
        const count =
          target.kind === "grantEncounters"
            ? adminEncounterGrantResponseSchema.parse(body).grantedCount
            : target.count;
        // 承認の取り消しは、方式によって戻し先が違う（クイズは参加中）ので、応答の戻し先で文を決める
        const revertedTo =
          target.kind === "reverse" ? adminReverseResponseSchema.parse(body).status : undefined;
        const done = { ...target, points, count, revertedTo };
        finish({ kind: "success", title: successTitle(done), message: successMessage(done) });
        refreshPendingSubmissions();
        await onDone(target, true, body);
        return;
      }
      // エラーの本文は { ok: false, error } の形。読めなくても、状態コードで文を決める
      const body: unknown = await res.json().catch(() => null);
      const error =
        body && typeof body === "object" && "error" in body && typeof body.error === "string"
          ? body.error
          : undefined;
      const status: number = res.status;
      // ログインの期限が切れていたら、ほかの画面と同じくログインし直す案内にする。読み直しても 401 なので読み直さない
      if (status === 401) {
        finish({ kind: "unauthorized" });
        return;
      }
      finish({
        kind: "error",
        title: failureTitle(target),
        message: failureMessage(status, error),
      });
      if (status === 409 || status === 404 || STALE_LIST_ERRORS.includes(error)) {
        refreshPendingSubmissions();
        await onDone(target, false);
      }
    } catch (e) {
      console.error("運営の操作に失敗しました", e);
      finish({
        kind: "error",
        title: failureTitle(target),
        message: failureMessage(0, undefined),
      });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  /** 行のボタンが押されたとき。確認の要る操作は確認を開き、承認はそのまま送る */
  function request(target: ActionTarget, opener: HTMLElement | null) {
    if (pending.current || confirming) return;
    if (confirmTexts(target) === null) {
      void send(target);
      return;
    }
    setResult(null);
    setConfirming({ target, opener });
  }

  /**
   * 確認で「確定する」が押されたとき。応答が返るまで確認は開いたままにし、「送信中…」を出す。
   * reason は差し戻し・非承認でメンバーに伝える理由（ReasonConfirm が確かめて整えた値。なければ null）
   */
  function confirm(reason: string | null = null) {
    if (!confirming || pending.current) return;
    void send(confirming.target, reason);
  }

  /** 確認で「やめる」（か Esc）が押されたとき。開いたボタンへのフォーカスの戻しは ConfirmAction が行う */
  function cancel() {
    if (pending.current) return;
    setConfirming(null);
  }

  /** 結果の表示を消す。同じ画面のほかの操作（デバイスの割り当て）を始めたときに、前の結果を残さないため */
  const clearResult = useCallback(() => setResult(null), []);

  return {
    busy,
    sending,
    clearResult,
    /** 行のボタンを押せない状態か（応答待ちか、確認を開いている） */
    locked: busy || confirming !== null,
    result,
    confirming: confirming?.target ?? null,
    /** 確認を開いたボタン。やめたときに ConfirmAction がここへフォーカスを戻す */
    confirmingOpener: confirming?.opener ?? null,
    request,
    confirm,
    cancel,
  };
}

/** 行に渡す操作の道具。useAdminAction の戻り値をそのまま渡す */
export type RowActions = Pick<
  ReturnType<typeof useAdminAction>,
  | "busy"
  | "sending"
  | "locked"
  | "confirming"
  | "confirmingOpener"
  | "request"
  | "confirm"
  | "cancel"
>;

/**
 * 行の中の操作ボタン 1 つ。押したボタンを控えて、確認をやめたときにフォーカスを戻せるようにする。
 * 同じ名前のボタンが行の数だけ並ぶので、読み上げでは誰の何への操作かを添える（「承認する（◯◯ さんの『タスク名』）」）
 */
export function ActionButton({
  target,
  actions,
  variant,
  sendingLabel,
  children,
}: {
  target: ActionTarget;
  actions: RowActions;
  variant: "outline" | "text";
  /** 応答を待つあいだの文字。確認を挟む操作では、確認のほうに「送信中…」が出るので要らない */
  sendingLabel?: string;
  children: string;
}) {
  const sending = actions.sending?.kind === target.kind && actions.sending.id === target.id;
  return (
    <Button
      variant={variant}
      size="sm"
      aria-disabled={actions.locked}
      onClick={(e) => actions.request(target, e.currentTarget)}
    >
      {sending && sendingLabel ? sendingLabel : children}
      <span className="sr-only">（{target.label}）</span>
    </Button>
  );
}

/**
 * その行で開いている確認。行の操作のどれかで確認を開いていれば、ボタンの下に出す。
 * current を渡すと、確認を開いた時点の値ではなく、いまの一覧の値で文を作る（開いているあいだに読み直しで状態が変わる画面のため。
 * 出会いの取り消しの戻す点数・付与の件数）。種類と ID が開いた確認と同じときだけ使う
 */
export function RowConfirm({
  ids,
  actions,
  current,
}: {
  ids: string[];
  actions: RowActions;
  current?: ActionTarget;
}) {
  const { confirming } = actions;
  if (!confirming || !ids.includes(confirming.id)) return null;
  const sameTarget =
    current !== undefined && current.kind === confirming.kind && current.id === confirming.id;
  const texts = confirmTexts(sameTarget ? current : confirming);
  if (!texts) return null;
  // 差し戻しと非承認（参加から外すも）は、メンバーに伝える理由を書ける。確認を閉じると部品ごと消えるので、書きかけも消える
  if (confirming.kind === "sendBack" || confirming.kind === "reject") {
    return <ReasonConfirm kind={confirming.kind} texts={texts} actions={actions} />;
  }
  return (
    <ConfirmAction
      question={texts.question}
      detail={<p>{texts.detail}</p>}
      confirmLabel={texts.confirmLabel}
      danger={texts.danger}
      opener={actions.confirmingOpener}
      busy={actions.busy}
      onConfirm={() => actions.confirm()}
      onCancel={actions.cancel}
    />
  );
}

/**
 * 差し戻し・非承認・「参加から外す」の確認。確認の中に、メンバーに伝える理由の入力欄を置く（#65・#78）。
 * 差し戻しでは、何を直せばよいかが分からないと本人が先へ進めないので必須、ほかは任意。
 * 確定を押したら、送る前に API と同じスキーマで確かめる。空のまま・200 文字を超えるなどで通らなければ、
 * 送らずに欄にエラーを付けてフォーカスを移す（maxLength で黙って切らない。maxLength は UTF-16 で数えるのでスキーマとずれる）。
 * 送信中は readOnly にする（disabled にするとフォーカスが外れる）。Enter は改行にしたいので form にはしない
 */
function ReasonConfirm({
  kind,
  texts,
  actions,
}: {
  kind: "sendBack" | "reject";
  texts: NonNullable<ReturnType<typeof confirmTexts>>;
  actions: RowActions;
}) {
  const id = useId();
  const required = kind === "sendBack";
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | undefined>(undefined);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  function confirm() {
    if (actions.busy) return;
    const schema = required ? adminReturnBodySchema : adminRejectBodySchema;
    const parsed = schema.safeParse({ reason: value });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "理由を見直してください");
      inputRef.current?.focus();
      return;
    }
    actions.confirm(parsed.data.reason ?? null);
  }

  const describedBy = [`${id}-hint`, `${id}-count`, error && `${id}-error`]
    .filter(Boolean)
    .join(" ");

  return (
    <ConfirmAction
      question={texts.question}
      detail={<p>{texts.detail}</p>}
      confirmLabel={texts.confirmLabel}
      danger={texts.danger}
      opener={actions.confirmingOpener}
      busy={actions.busy}
      onConfirm={confirm}
      onCancel={actions.cancel}
    >
      <div className="flex w-full flex-col gap-2">
        <label htmlFor={id} className="font-bold text-ink">
          {required
            ? "直してほしい点（必須、200 文字まで）"
            : "メンバーに伝える理由（任意、200 文字まで）"}
        </label>
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {required
            ? "メンバーの画面と、運営の参加者の画面に表示されます。"
            : "理由はメンバーの画面と、運営の参加者の画面に表示されます。"}
        </p>
        <textarea
          id={id}
          ref={inputRef}
          rows={3}
          value={value}
          readOnly={actions.busy}
          onChange={(e) => {
            setValue(e.target.value);
            // 直し始めたら、エラーは消す
            setError(undefined);
          }}
          aria-required={required || undefined}
          aria-describedby={describedBy}
          aria-invalid={error ? true : undefined}
          className={`${inputClass} ${borderFor(error)}`}
        />
        <RemainingCount id={id} value={value} max={RELEASED_NOTE_MAX} />
        {error && (
          <p id={`${id}-error`} className="text-sm font-bold text-red-700">
            ＊{error}
          </p>
        )}
      </div>
    </ConfirmAction>
  );
}
