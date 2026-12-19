import {
  type AdminEncounter,
  type AdminEncountersResponse,
  ENCOUNTER_POINTS,
  adminEncounterCancelResponseSchema,
  adminEncountersResponseSchema,
} from "@app/shared";
import { useEffect, useId, useRef, useState } from "react";
import { client, failureOf, type LoadFailure, responseError } from "../api";
import { ActionResult } from "../components/ActionResult";
import { Badge, type BadgeTone } from "../components/Badge";
import { Button } from "../components/Button";
import { Card } from "../components/Card";
import { LoadError, LoadMore, Loading, SessionExpired } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { UserLink } from "../components/UserLink";
import { displayName, formatDateTime } from "../format";
import { usePolling } from "../usePolling";
import {
  ActionButton,
  GRANT_ENCOUNTERS_ID,
  RowConfirm,
  type RowActions,
  useAdminAction,
} from "./adminApproval";

// 運営の出会いの画面（/admin/encounters）。デバイスが記録した出会いの一覧と、ポイントの付与・出会いの取り消し。
// 開いているあいだは 5 秒おきに新しい 50 件と未付与の件数を読み直し、デバイスから届いた出会いがすぐ並ぶようにする。
// 付与・取り消しのあとは、一覧を新しい 50 件に置き直す（「もっと見る」で足した古い行は捨て、もう一度読んでもらう）。

/** cursor を省くと最初のページ（新しい 50 件と未付与の件数）。続きは、前の応答の nextCursor をそのまま渡す */
async function fetchEncounters(cursor?: string): Promise<AdminEncountersResponse> {
  const res = await client.api.admin.encounters.$get({
    query: cursor === undefined ? {} : { cursor },
  });
  // 401 は型に出てこないので、number に広げて UnauthorizedError にできるようにする
  const status: number = res.status;
  if (!res.ok) throw responseError(status);
  return adminEncountersResponseSchema.parse(await res.json());
}

const fetchFirstPage = () => fetchEncounters();

/** 新しい順（会った日時、同じなら ID の大きい順）。API の並びと同じ */
function newestFirst(a: AdminEncounter, b: AdminEncounter): number {
  if (a.metAt !== b.metAt) return a.metAt < b.metAt ? 1 : -1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/**
 * 出している一覧に、届いた行を合わせる。ID が同じ行は置き換え（届いた行のほうを使う）、新しい行は足し、どの行も消さない
 */
function mergeRows(current: AdminEncounter[], incoming: AdminEncounter[]): AdminEncounter[] {
  const byId = new Map(current.map((row) => [row.id, row]));
  for (const row of incoming) byId.set(row.id, row);
  return [...byId.values()].sort(newestFirst);
}

/**
 * 画面に出している一覧。moreCursor は「もっと見る」で次に読む位置で、最初に読んだページから続けてたどる（ふだんの読み直しでは変えない）。
 * generation は一覧を最初のページに置き直した回数。置き直す前に始めた「もっと見る」の応答を捨てるのに使う
 * （置き直したページの nextCursor が前と同じ値になることがあるので、moreCursor の比較だけでは見分けられない）
 */
type List = {
  rows: AdminEncounter[];
  moreCursor: string | null;
  pendingCount: number;
  generation: number;
};

/**
 * 5 秒おきの読み直し・操作のあとの読み直しで届いた最初のページを、出している一覧に合わせる。
 *   - reset（付与・取り消しのあと）なら、一覧をそのページだけに置き直す。古い行は状態が分からないので捨て、もう一度「もっと見る」で読む
 *   - ページに続きがあり、出している行と 1 件も重ならない（タブが裏のあいだに 51 件以上届いた）ときも置き直す。
 *     合わせると、そのページと前に出していた行のあいだに、どこにも出ない行ができるため
 *   - それ以外は ID で置き換えて足す。「もっと見る」で足した古い行や、新しい行に押し出されて 50 件から外れた行も残す
 * keepId は確認を開いている行。置き直しても残す（確認と、やめたときのフォーカスの戻り先のボタンを消さないため）
 */
function applyFirstPage(
  current: List | null,
  page: AdminEncountersResponse,
  reset: boolean,
  keepId: string | null,
): List {
  const pendingCount = page.pendingCount ?? current?.pendingCount ?? 0;
  if (current === null) {
    return { rows: page.items, moreCursor: page.nextCursor, pendingCount, generation: 0 };
  }
  const shown = new Set(current.rows.map((row) => row.id));
  const gap = page.nextCursor !== null && !page.items.some((item) => shown.has(item.id));
  if (reset || gap) {
    const kept = current.rows.filter((row) => row.id === keepId);
    return {
      rows: mergeRows(kept, page.items),
      moreCursor: page.nextCursor,
      pendingCount,
      generation: current.generation + 1,
    };
  }
  return { ...current, rows: mergeRows(current.rows, page.items), pendingCount };
}

const statusBadges: Record<AdminEncounter["status"], { tone: BadgeTone; label: string }> = {
  pending: { tone: "waiting", label: "未付与" },
  granted: { tone: "success", label: "付与済み" },
  cancelled: { tone: "neutral", label: "取り消し済み" },
};

/** 状態のラベル。付与のあとに取り消したものは、ポイントも戻したことまで書く */
function statusBadge(encounter: AdminEncounter) {
  if (encounter.status === "cancelled" && encounter.grantedAt !== null) {
    return { tone: "neutral" as const, label: "取り消し済み（ポイントも戻した）" };
  }
  return statusBadges[encounter.status];
}

export function AdminEncountersPage() {
  const [list, setList] = useState<List | null>(null);
  /** 付与・取り消しが終わったか。次に反映する最初のページで、一覧を置き直す */
  const resetPending = useRef(false);
  /** 確認を開いている行の ID。一覧を置き直しても、その行は残す */
  const confirmingId = useRef<string | null>(null);

  const { state, failure, refresh } = usePolling(fetchFirstPage, {
    onUpdate: (page) => {
      const reset = resetPending.current;
      resetPending.current = false;
      const keepId = confirmingId.current;
      setList((current) => applyFirstPage(current, page, reset, keepId));
    },
  });

  const { result, ...actions } = useAdminAction((target, ok, body) => {
    // 付与・取り消しのあとは、成功でも失敗（409・404）でも、一覧を最初のページに置き直す。
    // 付与は日付に関係なく未付与の全部に効き、ほかの運営の操作もありうるので、画面側で行の状態を推測して書き換えない。
    // 世代を進めて、いま待っている「もっと見る」の応答（操作の前の状態）を捨てる
    const cancelled =
      ok && target.kind === "cancelEncounter"
        ? adminEncounterCancelResponseSchema.safeParse(body)
        : null;
    setList(
      (current) =>
        current && {
          ...current,
          // 取り消した行は、応答の出会いをそのまま出す（置き直しが届くまでのあいだ、古い状態を出さないため）
          rows: cancelled?.success
            ? mergeRows(current.rows, [cancelled.data.encounter])
            : current.rows,
          generation: current.generation + 1,
        },
    );
    resetPending.current = true;
    // 操作が終わると確認は閉じる。読み直しの応答が、閉じたあとの描画より先に届いても、閉じた確認の行を残さない
    confirmingId.current = null;
    // 読み直す。操作の前に始めた読み直しの応答は捨てる（操作の結果を、操作の前の状態に巻き戻さないため）
    refresh();
  });
  useEffect(() => {
    confirmingId.current = actions.confirming?.id ?? null;
  });

  return (
    <>
      <PageTitle title="出会い">
        デバイスが記録した出会いの一覧です。ポイントは、下のボタンを押したときに付きます。
      </PageTitle>

      <ActionResult result={result} />

      {state.status === "loading" && <Loading />}
      {/* 401 なら、ほかの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="出会いを読み込めませんでした" reason={state.reason} onRetry={refresh} />
      )}

      {state.status === "ok" && list && (
        <>
          {/* 読み直しが 401 になったら、一覧は止まったままなので、ログインし直す案内を出す（通信の失敗は、次の回で直りうるので出さない） */}
          {failure === "unauthorized" && <SessionExpired />}
          <GrantCard pendingCount={list.pendingCount} actions={actions} />
          <EncounterList list={list} setList={setList} actions={actions} />
        </>
      )}
    </>
  );
}

/** 付与のボタン。未付与が 0 件のときは押せない状態にし、理由を添える */
function GrantCard({ pendingCount, actions }: { pendingCount: number; actions: RowActions }) {
  const noneId = useId();
  const none = pendingCount === 0;
  // 確認の文の件数は、確認を開いた時点ではなく、いまの件数で作る（開いているあいだの読み直しで変わる）
  const target = {
    kind: "grantEncounters",
    id: GRANT_ENCOUNTERS_ID,
    label: "",
    count: pendingCount,
  } as const;
  return (
    <Card title="ポイントの付与">
      {none ? (
        <p id={noneId}>付与する出会いはありません。</p>
      ) : (
        <div>
          <p className="font-bold">まだポイントを付けていない出会いが {pendingCount} 件あります</p>
          <p className="mt-1 text-sm text-ink-muted">
            1 件につき、2 人に {ENCOUNTER_POINTS} ポイントずつ付きます。
          </p>
        </div>
      )}
      <div>
        {/* 押せない状態でもフォーカスが外れないよう、disabled ではなく aria-disabled にし、押されたら何もしない */}
        <Button
          aria-disabled={none || actions.locked}
          aria-describedby={none ? noneId : undefined}
          onClick={(e) => {
            if (none) return;
            actions.request(target, e.currentTarget);
          }}
        >
          ポイントを付ける
        </Button>
      </div>
      <RowConfirm ids={[GRANT_ENCOUNTERS_ID]} actions={actions} current={target} />
    </Card>
  );
}

/**
 * 出会いの一覧と「もっと見る」。続きは usePagedList と同じ守り（二重押しを ref で止める・送ったときと違う続きを待っていたら捨てる・
 * 画面を離れたあとの応答を捨てる）に加え、待っているあいだに一覧を置き直していたら捨てる。usePagedList は最初のページを 1 回しか受け取らず、読み直しで届いた行を合わせられないため、ここで持つ
 */
function EncounterList({
  list,
  setList,
  actions,
}: {
  list: List;
  setList: (update: (current: List | null) => List | null) => void;
  actions: RowActions;
}) {
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<LoadFailure | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function loadMore() {
    const cursor = list.moreCursor;
    const generation = list.generation;
    if (inFlight.current || cursor === null) return;
    inFlight.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const page = await fetchEncounters(cursor);
      if (!mounted.current) return;
      // 待っているあいだに一覧を置き直した（操作のあと・読み直しで穴ができた）なら、操作の前の状態かもしれないので捨てる
      setList((current) =>
        current && current.generation === generation && current.moreCursor === cursor
          ? { ...current, rows: mergeRows(current.rows, page.items), moreCursor: page.nextCursor }
          : current,
      );
    } catch (e) {
      console.error("続きを読み込めませんでした", e);
      if (mounted.current) setError(failureOf(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setLoadingMore(false);
    }
  }

  return (
    <Card title="出会いの一覧">
      {list.rows.length === 0 ? (
        <p className="text-ink-muted">
          まだ出会いの記録がありません。デバイスを持ったメンバーどうしが会うと、ここに並びます。
        </p>
      ) : (
        <>
          <ul aria-label="出会いの一覧" className="flex w-full flex-col gap-3">
            {list.rows.map((encounter) => (
              <EncounterRow key={encounter.id} encounter={encounter} actions={actions} />
            ))}
          </ul>
          {/* 置き直すと続きの有無が戻ることがあるので、置き直したら作り直す（読み切ったときの「すべて表示しました。」を出せるように） */}
          <LoadMore
            key={list.generation}
            hasMore={list.moreCursor !== null}
            loading={loadingMore}
            error={error}
            onLoadMore={() => void loadMore()}
          />
        </>
      )}
    </Card>
  );
}

function EncounterRow({ encounter, actions }: { encounter: AdminEncounter; actions: RowActions }) {
  const [first, second] = encounter.users;
  const label = `${displayName(first)} さんと ${displayName(second)} さんの出会い`;
  const badge = statusBadge(encounter);
  // 取り消しの確認を開いているあいだに、ほかの運営が取り消して状態が変わっても、確認を開いたボタンは残す（やめたときのフォーカスの戻り先）
  const cancellable = encounter.status !== "cancelled" || actions.confirming?.id === encounter.id;
  // 確認の文（戻す点数）も、確認を開いた時点ではなく、いまの行の状態で作る
  const target = {
    kind: "cancelEncounter",
    id: encounter.id,
    label,
    // 付与済みなら、確認の文に戻す点数を入れる
    points: encounter.status === "granted" ? ENCOUNTER_POINTS : undefined,
  } as const;
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
        <UserLink user={first} />
        <span>と</span>
        <UserLink user={second} />
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
      <p className="flex flex-wrap gap-x-3 text-sm text-ink-muted">
        <time dateTime={encounter.metAt}>{formatDateTime(encounter.metAt)}</time>
        {/* 電波の強さと秒数は、おかしな記録（遠すぎる・短すぎる）を見つけるための手がかり */}
        {encounter.rssi !== null && <span>電波の強さ {encounter.rssi} dBm</span>}
        {encounter.durationSec !== null && <span>近くにいた時間 {encounter.durationSec} 秒</span>}
      </p>
      {cancellable && (
        <>
          <div>
            <ActionButton variant="text" actions={actions} target={target}>
              取り消す
            </ActionButton>
          </div>
          <RowConfirm ids={[encounter.id]} actions={actions} current={target} />
        </>
      )}
    </li>
  );
}
