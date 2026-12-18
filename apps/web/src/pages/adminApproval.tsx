import { type PublicUser, adminApproveResponseSchema } from "@app/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { client, failureOf, type LoadFailure } from "../api";
import type { ActionResultValue } from "../components/ActionResult";
import { Button } from "../components/Button";
import { ConfirmAction } from "../components/ConfirmAction";
import { displayName } from "../format";

// 運営画面（承認画面 AdminSubmissionsPage、参加者の画面 AdminParticipantsPage、メンバーの画面 AdminMembersPage）で共通の道具。
// 承認・非承認・取り消し・メンバーの無効化と解除の呼び出しと結果の文、読み直しの世代管理、日時とメンバーの表示をまとめる。
// 結果の表示（ActionResult）と確認（ConfirmAction）は、メンバーの画面と共通の部品を使う。

const jstFormat = new Intl.DateTimeFormat("ja-JP", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/** ISO 8601（UTC）を日本時間で出す。端末のタイムゾーンには左右されない */
export function formatJst(iso: string): string {
  return jstFormat.format(new Date(iso));
}

/** メンバーのアイコンと名前 */
export function UserBadge({ user }: { user: PublicUser }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {user.avatarUrl ? (
        // 名前を隣に出しているので、画像は読み上げない
        <img src={user.avatarUrl} alt="" className="size-8 shrink-0 rounded-full" />
      ) : (
        <span aria-hidden="true" className="size-8 shrink-0 rounded-full bg-solid-gray-200" />
      )}
      <span className="min-w-0 break-all">{displayName(user)}</span>
    </span>
  );
}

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

  useEffect(() => {
    let ignore = false;
    fetcher()
      .then((data) => {
        if (!ignore) setState({ status: "ready", data });
      })
      .catch((e: unknown) => {
        console.error("一覧を読み込めませんでした", e);
        if (!ignore) setState({ status: "error", reason: failureOf(e) });
      });
    return () => {
      ignore = true;
    };
  }, [fetcher, reloadCount]);

  const reload = useCallback(() => setReloadCount((n) => n + 1), []);

  return { state, setState, reload };
}

export type ActionKind = "approve" | "reject" | "reverse" | "disable" | "enable";

/** 操作の対象。label は結果の文に使う（例: 「◯◯ さんの『タスク名』」、メンバーの無効化・解除では「◯◯ さん」） */
export type ActionTarget = { kind: ActionKind; id: string; label: string; points?: number };

const successTitles: Record<ActionKind, string> = {
  approve: "承認しました",
  reject: "非承認にしました",
  reverse: "承認を取り消しました",
  disable: "無効にしました",
  enable: "有効に戻しました",
};

function successMessage(target: ActionTarget): string {
  if (target.kind === "approve") {
    const points = target.points === undefined ? "" : `（+${target.points} ポイント）`;
    return `${target.label}を承認しました${points}。`;
  }
  if (target.kind === "reject") return `${target.label}を非承認にしました。`;
  if (target.kind === "disable") {
    return `${target.label}を無効にしました。ログイン中のセッションを切り、参加中・承認待ちのタスクから外しました。`;
  }
  if (target.kind === "enable")
    return `${target.label}を有効に戻しました。次からログインできます。`;
  return `${target.label}の承認を取り消し、承認待ちに戻しました。`;
}

const failureTitles: Record<ActionKind, string> = {
  approve: "承認できませんでした",
  reject: "非承認にできませんでした",
  reverse: "承認を取り消せませんでした",
  disable: "無効にできませんでした",
  enable: "有効に戻せませんでした",
};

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
  }
  if (status === 404) return "対象が見つかりませんでした。最新の一覧を読み込み直しました。";
  if (status === 403) return "この操作は運営のみ利用できます。";
  return "処理に失敗しました。もう一度お試しください。";
}

function callApi(kind: ActionKind, id: string) {
  switch (kind) {
    case "approve":
      return client.api.admin.progress[":progressId"].approve.$post({ param: { progressId: id } });
    case "reject":
      return client.api.admin.progress[":progressId"].reject.$post({ param: { progressId: id } });
    case "reverse":
      return client.api.admin["point-entries"][":entryId"].reverse.$post({
        param: { entryId: id },
      });
    case "disable":
      return client.api.admin.members[":userId"].disable.$post({ param: { userId: id } });
    case "enable":
      return client.api.admin.members[":userId"].enable.$post({ param: { userId: id } });
  }
}

/** 確認を挟む操作の、問いかけ・補足・確定ボタンの文。承認とメンバーの解除はあとで取り消せるので確認しない */
function confirmTexts(target: ActionTarget) {
  if (target.kind === "disable") {
    return {
      question: `${target.label}を無効にしますか？`,
      detail:
        "ログイン中のセッションは切れ、参加中・承認待ちのタスクから外れます。獲得済みのポイントは残ります。有効に戻しても、外れたタスクは戻りません。",
      confirmLabel: "無効化を確定する",
    };
  }
  if (target.kind === "reject") {
    return {
      question: `${target.label}を非承認にしますか？`,
      detail: "参加が取り消されます。",
      confirmLabel: "非承認を確定する",
    };
  }
  if (target.kind === "reverse") {
    const points = target.points === undefined ? "" : `${target.points} ポイントを差し引き、`;
    return {
      question: `${target.label}の承認を取り消しますか？`,
      detail: `${points}承認待ちに戻します。`,
      confirmLabel: "取り消しを確定する",
    };
  }
  return null;
}

/** 確認を開いている操作。どのボタンから開いたかを控え、やめたときにそこへフォーカスを戻す（ConfirmAction が戻す） */
type Confirming = { target: ActionTarget; opener: HTMLElement | null };

/**
 * 承認・非承認・取り消しを行う。非承認と取り消しは、押した行の中に確認を出してから送る。
 * 確認を開いているあいだと応答を待つあいだは、ほかの操作を受け付けない（locked）。
 * onDone は、成功したときと、状態が変わっていた（409・404）ときに呼ばれる。画面はそこで一覧を読み直す
 */
export function useAdminAction(onDone: (target: ActionTarget, ok: boolean) => void) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ActionResultValue | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  // 同じ描画のうちに 2 回押されても止められるよう、state ではなく ref で見る
  const pending = useRef(false);

  async function send(target: ActionTarget) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setResult(null);
    try {
      const res = await callApi(target.kind, target.id);
      if (res.ok) {
        // 承認で付いた点数は、一覧を読んだ時点ではなく承認した時点の配点なので、応答の値を出す
        const points =
          target.kind === "approve"
            ? adminApproveResponseSchema.parse(await res.json()).entry.points
            : target.points;
        setResult({
          kind: "success",
          title: successTitles[target.kind],
          message: successMessage({ ...target, points }),
        });
        onDone(target, true);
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
        setResult({ kind: "unauthorized" });
        return;
      }
      setResult({
        kind: "error",
        title: failureTitles[target.kind],
        message: failureMessage(status, error),
      });
      if (status === 409 || status === 404) onDone(target, false);
    } catch (e) {
      console.error("運営の操作に失敗しました", e);
      setResult({
        kind: "error",
        title: failureTitles[target.kind],
        message: failureMessage(0, undefined),
      });
    } finally {
      pending.current = false;
      setBusy(false);
      // 確認を開いたまま待っていたなら、結果が出たので閉じる（フォーカスは ActionResult へ移る）
      setConfirming(null);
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

  /** 確認で「確定する」が押されたとき。応答が返るまで確認は開いたままにし、「送信中…」を出す */
  function confirm() {
    if (!confirming || pending.current) return;
    void send(confirming.target);
  }

  /** 確認で「やめる」（か Esc）が押されたとき。開いたボタンへのフォーカスの戻しは ConfirmAction が行う */
  function cancel() {
    if (pending.current) return;
    setConfirming(null);
  }

  return {
    busy,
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
  "busy" | "locked" | "confirming" | "confirmingOpener" | "request" | "confirm" | "cancel"
>;

/** 行の中の操作ボタン 1 つ。押したボタンを控えて、確認をやめたときにフォーカスを戻せるようにする */
export function ActionButton({
  target,
  actions,
  variant,
  children,
}: {
  target: ActionTarget;
  actions: RowActions;
  variant: "outline" | "text";
  children: string;
}) {
  return (
    <Button
      variant={variant}
      size="sm"
      aria-disabled={actions.locked}
      onClick={(e) => actions.request(target, e.currentTarget)}
    >
      {children}
    </Button>
  );
}

/** その行で開いている確認。行の操作のどれかで確認を開いていれば、ボタンの下に出す */
export function RowConfirm({ ids, actions }: { ids: string[]; actions: RowActions }) {
  const { confirming } = actions;
  if (!confirming || !ids.includes(confirming.id)) return null;
  const texts = confirmTexts(confirming);
  if (!texts) return null;
  return (
    <ConfirmAction
      question={texts.question}
      detail={<p>{texts.detail}</p>}
      confirmLabel={texts.confirmLabel}
      opener={actions.confirmingOpener}
      busy={actions.busy}
      onConfirm={actions.confirm}
      onCancel={actions.cancel}
    />
  );
}
