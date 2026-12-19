import { UNREAD_COUNT_CAP, unreadCountResponseSchema } from "@app/shared";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useLocation } from "react-router";
import { client, responseError } from "./api";
import { useAuth } from "./auth";

// お知らせの未読の件数（ヘッダーのベルの数字）と、この画面で既読にした通知（#61）。
// Layout の外側で 1 つだけ持ち、ベルとお知らせの一覧・詳細から使う。
// 数字の正は、いつも API の応答。既読にしたときの引き算は、応答が届くまでのつなぎ。
//
// 既読の操作（1 件の既読・すべて既読）は、まとめて「進行中の操作」として数える。
// 進行中の操作があるあいだは件数を取り直さず（終わる前の古い件数で、引いた数字が戻るため）、
// 操作が 0 になったときにだけ取り直す。応答が返らない操作で取り直しが止まり続けないよう、既読の送信には期限を付ける。

/** 既読の送信の期限（ミリ秒）。過ぎたら失敗として扱い、進行中の操作から外す */
export const READ_TIMEOUT_MS = 10_000;

/**
 * この画面で既読にした通知の ID。
 *   pending    … 1 件の既読を送信中
 *   allPending … 「すべて既読」を送信中で、押した時点で一覧に出ていた行
 *   done       … 既読にできた（1 件の既読・すべて既読のどちらでも、成功したもの）
 */
type Marks = {
  pending: ReadonlySet<string>;
  allPending: ReadonlySet<string>;
  done: ReadonlySet<string>;
};

const emptyMarks: Marks = { pending: new Set(), allPending: new Set(), done: new Set() };

/** すべて既読にした結果。失敗（通信の失敗・期限切れ・429・500 など）は例外で返す（429 は RateLimitedError） */
export type MarkAllReadResult = "ok" | "unauthorized";

type UnreadCountState = {
  /** 未読の件数（0〜UNREAD_COUNT_CAP）。UNREAD_COUNT_CAP は「その件数以上」を表す */
  count: number;
  /** この画面で既読にした（送信中か、既読にできた）通知か。一覧の未読の印を消すのに使う */
  isMarked: (id: string) => boolean;
  /**
   * 1 件を既読にする（POST /api/notifications/:id/read を送る）。
   * wasUnread は、API の応答でその通知が未読だったか。未読で、まだこの画面で既読にしていないときだけ、件数を 1 減らして送る。
   * 応答は待たない（一覧の行を押したら、そのまま押した先へ移るため）
   */
  markRead: (id: string, wasUnread: boolean) => void;
  /**
   * すべて既読にする。件数をすぐ 0 にする。ids は押した時点で一覧に出ている行で、送信中は既読の表示にし、
   * 成功したら「既読にできた」に入れる（失敗したら外し、操作の前の表示に戻る）
   */
  markAllRead: (ids: readonly string[]) => Promise<MarkAllReadResult>;
  /**
   * 件数を取り直す。ページを移ったとき・タブへ戻ったとき以外に、新しい通知が届いたと分かったときに呼ぶ
   * （ホームのお祝いのカードが、出会いの付与を受け取ったとき）。既読の操作の途中なら何もしない（終わったときに取り直す）
   */
  refreshCount: () => void;
};

const UnreadCountContext = createContext<UnreadCountState | null>(null);

function without(set: ReadonlySet<string>, ids: Iterable<string>): Set<string> {
  const next = new Set(set);
  for (const id of ids) next.delete(id);
  return next;
}

function withAll(set: ReadonlySet<string>, ids: Iterable<string>): Set<string> {
  const next = new Set(set);
  for (const id of ids) next.add(id);
  return next;
}

/**
 * 未読の件数を取り、アプリ全体から使えるようにする。App の中（ルーターとログイン状態の内側）に置く。
 * 取り直すとき: ログイン中の人が決まった・替わったとき、ページを移ったとき（location.key）、タブが見える状態に戻ったとき、
 * 進行中の既読の操作が 0 になったとき、refreshCount を呼ばれたとき（ホームのお祝いのカードが出会いの付与を受け取ったとき）。
 * ベルの件数のために一定の間隔では取り直さない。未ログインのあいだは取りに行かない
 */
export function UnreadCountProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const userId = me?.id ?? null;
  const location = useLocation();
  const [count, setCount] = useState(0);
  const [marks, setMarks] = useState<Marks>(emptyMarks);
  /**
   * いまの数字と既読にした通知が、だれのものか。ログイン中の人が替わったら（ログアウト・別の人でのログインを含む）、
   * 前の人の数字と既読にした通知を、替わった描画のうちに捨てる（effect で捨てると、一瞬前の人の数字が出るため）
   */
  const [owner, setOwner] = useState<string | null>(userId);
  if (owner !== userId) {
    setOwner(userId);
    setCount(0);
    setMarks(emptyMarks);
  }
  /** 同じ描画のうちに 2 回呼ばれても判定できるよう、marks と同じものを ref にも持つ */
  const marksRef = useRef<Marks>(emptyMarks);
  /** 件数の取り直しの番号。最後に送ったものの応答だけを反映する。既読の操作を始めたとき・401 のとき・利用者が替わったときにも進める */
  const generation = useRef(0);
  /**
   * ログインの番号。利用者が替わるたびに進める（同じ人が A → 未ログイン → A と認証し直したときも進む）。
   * 応答が届いたときに、送ったときの番号のままかを確かめ、前のセッションの応答を捨てる
   */
  const session = useRef(0);
  /** いまの利用者。未ログインなら null */
  const userRef = useRef<string | null>(userId);
  /** 進行中の既読の操作の数（1 件の既読・すべて既読） */
  const ops = useRef(0);

  const updateMarks = useCallback((update: (prev: Marks) => Marks) => {
    marksRef.current = update(marksRef.current);
    setMarks(marksRef.current);
  }, []);

  /** 401 を受けたとき。数字を 0 にし、それより前に送った件数の応答で上書きされないよう、取り直しの番号を進める */
  const onUnauthorized = useCallback(() => {
    generation.current++;
    setCount(0);
  }, []);

  /** 件数を取り直す。失敗したら画面にエラーは出さず、前の数字を残す。401 なら 0 にして、それ以上は何もしない */
  const refresh = useCallback(() => {
    if (userRef.current === null) return;
    const sent = ++generation.current;
    const sentSession = session.current;
    const latest = () => sent === generation.current && sentSession === session.current;
    client.api.notifications["unread-count"]
      .$get()
      .then(async (res) => {
        if (!latest()) return;
        // requireUser が返す 401 は、ルートの型に出てこないので、number に広げて見る。
        // ログイン切れの案内は、開いているページ自身の読み込みが出す。ここから確かめ直すと、ページごと読み込み中に替わってしまうため呼ばない
        const status: number = res.status;
        if (status === 401) {
          onUnauthorized();
          return;
        }
        if (!res.ok) throw new Error(`API が ${status} を返しました`);
        const body = unreadCountResponseSchema.parse(await res.json());
        if (latest()) setCount(body.count);
      })
      .catch((e: unknown) => {
        console.error("お知らせの未読の件数を読み込めませんでした", e);
      });
  }, [onUnauthorized]);

  /** 既読の操作を始める。取り直しの番号を進め（操作より前に送った件数の応答で、引いた数字を戻さない）、始めたときのログインの番号を返す */
  const startOp = useCallback(() => {
    ops.current++;
    generation.current++;
    return session.current;
  }, []);

  /**
   * 既読の操作を終える。前のセッションの操作なら何もしない（数は利用者が替わったときに 0 に戻している）。
   * 進行中の操作が 0 になったら取り直す。401 で終えた操作は取り直さない（数字は 0 のまま）
   */
  const endOp = useCallback(
    (opSession: number, refreshAfter: boolean) => {
      if (opSession !== session.current) return;
      ops.current = Math.max(0, ops.current - 1);
      if (refreshAfter && ops.current === 0) refresh();
    },
    [refresh],
  );

  // ログイン中の人が替わったら、前の人あての応答と操作を捨てられるよう、番号を進める（次の effect で取り直す）
  useEffect(() => {
    userRef.current = userId;
    session.current++;
    generation.current++;
    ops.current = 0;
    marksRef.current = emptyMarks;
  }, [userId]);

  // ページを移ったときと、最初に開いたとき（利用者が決まったとき）に取り直す。既読の操作の途中なら、終わったときに取り直す
  useEffect(() => {
    if (ops.current === 0) refresh();
  }, [location.key, userId, refresh]);

  // タブが再び見える状態になったときに取り直す
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === "visible" && ops.current === 0) refresh();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const markRead = useCallback(
    (id: string, wasUnread: boolean) => {
      if (userRef.current === null) return;
      const { pending, allPending, done } = marksRef.current;
      // 既読の行を押したとき、一覧で押したあとに詳細でも既読にするとき、すべて既読にした行を押したときは、減らさない（送りもしない）
      if (!wasUnread || pending.has(id) || allPending.has(id) || done.has(id)) return;
      const opSession = startOp();
      updateMarks((prev) => ({ ...prev, pending: withAll(prev.pending, [id]) }));
      // 上限（「100 件以上」）のときは、実際の件数が分からないので引かない
      setCount((n) => (n >= UNREAD_COUNT_CAP ? n : Math.max(0, n - 1)));

      const current = () => opSession === session.current;
      /** 失敗したら送信中から外す（行の未読の印が戻り、もう一度押せば送り直せる） */
      const release = () => {
        if (current()) updateMarks((prev) => ({ ...prev, pending: without(prev.pending, [id]) }));
      };
      client.api.notifications[":id"].read
        .$post({ param: { id } }, { init: { signal: AbortSignal.timeout(READ_TIMEOUT_MS) } })
        .then((res) => {
          if (!current()) return;
          const status: number = res.status;
          if (res.ok) {
            updateMarks((prev) => ({
              ...prev,
              pending: without(prev.pending, [id]),
              done: withAll(prev.done, [id]),
            }));
            endOp(opSession, true);
            return;
          }
          release();
          if (status === 401) {
            onUnauthorized();
            endOp(opSession, false);
            return;
          }
          // 消された通知（404）や、操作が多すぎた（429）も、件数を取り直せば正しい数字になる。どちらも起こりうる失敗なので記録しない
          if (status !== 404 && status !== 429)
            console.error(`お知らせを既読にできませんでした（${status}）`);
          endOp(opSession, true);
        })
        .catch((e: unknown) => {
          // 通信の失敗と期限切れ（応答が返らない）は、同じく失敗として扱う
          console.error("お知らせを既読にできませんでした", e);
          release();
          endOp(opSession, true);
        });
    },
    [endOp, onUnauthorized, startOp, updateMarks],
  );

  const markAllRead = useCallback(
    async (ids: readonly string[]): Promise<MarkAllReadResult> => {
      const opSession = startOp();
      const current = () => opSession === session.current;
      setCount(0);
      updateMarks((prev) => ({ ...prev, allPending: withAll(prev.allPending, ids) }));
      let refreshAfter = true;
      try {
        const res = await client.api.notifications["read-all"].$post(undefined, {
          init: { signal: AbortSignal.timeout(READ_TIMEOUT_MS) },
        });
        const status: number = res.status;
        if (status === 401) {
          refreshAfter = false;
          if (current()) {
            updateMarks((prev) => ({ ...prev, allPending: without(prev.allPending, ids) }));
            onUnauthorized();
          }
          return "unauthorized";
        }
        // 429 は RateLimitedError にして、画面で「操作が多すぎます…」を出せるようにする
        if (!res.ok) throw responseError(status);
        if (current()) {
          updateMarks((prev) => ({
            ...prev,
            allPending: without(prev.allPending, ids),
            done: withAll(prev.done, ids),
          }));
        }
        return "ok";
      } catch (e) {
        // 失敗したら送信中の印だけを外す。前に既読にできた行は「既読にできた」に残るので、操作の前の表示に戻る
        if (current()) {
          updateMarks((prev) => ({ ...prev, allPending: without(prev.allPending, ids) }));
        }
        throw e;
      } finally {
        endOp(opSession, refreshAfter);
      }
    },
    [endOp, onUnauthorized, startOp, updateMarks],
  );

  const refreshCount = useCallback(() => {
    if (ops.current === 0) refresh();
  }, [refresh]);

  const value = useMemo(
    () => ({
      count,
      isMarked: (id: string) =>
        marks.pending.has(id) || marks.allPending.has(id) || marks.done.has(id),
      markRead,
      markAllRead,
      refreshCount,
    }),
    [count, marks, markRead, markAllRead, refreshCount],
  );
  return <UnreadCountContext value={value}>{children}</UnreadCountContext>;
}

export function useUnreadCount(): UnreadCountState {
  const value = useContext(UnreadCountContext);
  if (!value) throw new Error("useUnreadCount は UnreadCountProvider の中で使ってください");
  return value;
}
