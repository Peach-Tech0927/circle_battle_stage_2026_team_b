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
import { client } from "./api";
import { useAuth } from "./auth";

// お知らせの未読の件数（ヘッダーのベルの数字）と、この画面で既読にした通知（#61）。
// Layout の外側で 1 つだけ持ち、ベルとお知らせの一覧・詳細から使う。
// 数字の正は、いつも API の応答。既読にしたときの引き算は、応答が届くまでのつなぎ。

/** この画面で既読にした通知の ID。送信中（応答待ち）と、既読にできた（成功した）を分けて持つ */
type Marks = { pending: ReadonlySet<string>; done: ReadonlySet<string> };

const emptyMarks: Marks = { pending: new Set(), done: new Set() };

/** すべて既読にした結果。失敗（通信の失敗・500 など）は例外で返す */
export type MarkAllReadResult = "ok" | "unauthorized";

type UnreadCountState = {
  /** 未読の件数（0〜UNREAD_COUNT_CAP）。UNREAD_COUNT_CAP は「その件数以上」を表す */
  count: number;
  /** この画面で既読にした（送信中か、既読にできた）通知か。一覧の未読の印を消すのに使う */
  isMarked: (id: string) => boolean;
  /**
   * 1 件を既読にする（POST /api/notifications/:id/read を送る）。
   * wasUnread は、API の応答でその通知が未読だったか。未読で、まだこの画面で既読にしていないときだけ、件数を 1 減らして送る。
   * 応答は待たない（一覧の行を押したら、そのまま押した先へ移るため）。成功・失敗のどちらでも、終わったら件数を取り直す
   */
  markRead: (id: string, wasUnread: boolean) => void;
  /** すべて既読にする。件数をすぐ 0 にし、終わったら取り直す */
  markAllRead: () => Promise<MarkAllReadResult>;
};

const UnreadCountContext = createContext<UnreadCountState | null>(null);

/**
 * 未読の件数を取り、アプリ全体から使えるようにする。App の中（ルーターとログイン状態の内側）に置く。
 * 取り直すとき: ログイン中の人が決まった・替わったとき、ページを移ったとき（location.key）、タブが見える状態に戻ったとき。
 * 一定の間隔では取り直さない。未ログインのあいだは取りに行かない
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
  /** 件数の取り直しの番号。最後に送ったものの応答だけを反映する。既読の操作を始めたときと、利用者が替わったときにも進める */
  const generation = useRef(0);
  /** いまの利用者。応答が届いたときに、送ったときの利用者のままかを確かめる */
  const userRef = useRef<string | null>(userId);

  const updateMarks = useCallback((update: (prev: Marks) => Marks) => {
    marksRef.current = update(marksRef.current);
    setMarks(marksRef.current);
  }, []);

  /** 件数を取り直す。失敗したら画面にエラーは出さず、前の数字を残す。401 なら 0 にして、それ以上は何もしない */
  const refresh = useCallback(() => {
    const user = userRef.current;
    if (user === null) return;
    const sent = ++generation.current;
    const latest = () => sent === generation.current && user === userRef.current;
    client.api.notifications["unread-count"]
      .$get()
      .then(async (res) => {
        if (!latest()) return;
        // requireUser が返す 401 は、ルートの型に出てこないので、number に広げて見る。
        // ログイン切れの案内は、開いているページ自身の読み込みが出す。ここから確かめ直すと、ページごと読み込み中に替わってしまうため呼ばない
        const status: number = res.status;
        if (status === 401) {
          setCount(0);
          return;
        }
        if (!res.ok) throw new Error(`API が ${status} を返しました`);
        const body = unreadCountResponseSchema.parse(await res.json());
        if (latest()) setCount(body.count);
      })
      .catch((e: unknown) => {
        console.error("お知らせの未読の件数を読み込めませんでした", e);
      });
  }, []);

  // ログイン中の人が替わったら、前の人あての応答を捨てられるよう、利用者と取り直しの番号を替える（次の effect で取り直す）
  useEffect(() => {
    userRef.current = userId;
    generation.current++;
    marksRef.current = emptyMarks;
  }, [userId]);

  // ページを移ったときと、最初に開いたとき（利用者が決まったとき）に取り直す
  useEffect(() => {
    // 既読の送信中は取り直さない。送信が終わったときに取り直すので、それより前の数字で、引いた数字を戻さない
    if (marksRef.current.pending.size > 0) return;
    refresh();
  }, [location.key, userId, refresh]);

  // タブが再び見える状態になったときに取り直す
  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === "visible" && marksRef.current.pending.size === 0) refresh();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const markRead = useCallback(
    (id: string, wasUnread: boolean) => {
      const user = userRef.current;
      if (user === null) return;
      const { pending, done } = marksRef.current;
      // 既読の行を押したとき、一覧で押したあとに詳細でも既読にするときは、減らさない（送り直しもしない）
      if (!wasUnread || pending.has(id) || done.has(id)) return;
      // 操作より前に送った件数の応答が、引いた数字を戻さないよう、取り直しの番号を進める
      generation.current++;
      updateMarks((prev) => ({ ...prev, pending: new Set(prev.pending).add(id) }));
      // 上限（「100 件以上」）のときは、実際の件数が分からないので引かない
      setCount((n) => (n >= UNREAD_COUNT_CAP ? n : Math.max(0, n - 1)));

      const removePending = (prev: Marks) => {
        const next = new Set(prev.pending);
        next.delete(id);
        return next;
      };
      client.api.notifications[":id"].read
        .$post({ param: { id } })
        .then((res) => {
          if (user !== userRef.current) return;
          const status: number = res.status;
          if (res.ok) {
            updateMarks((prev) => ({
              pending: removePending(prev),
              done: new Set(prev.done).add(id),
            }));
            refresh();
            return;
          }
          // 失敗したら送信中から外す（行の未読の印が戻り、もう一度押せば送り直せる）
          updateMarks((prev) => ({ ...prev, pending: removePending(prev) }));
          if (status === 401) {
            setCount(0);
            return;
          }
          // 消された通知（404）なども、件数を取り直せば正しい数字になる
          if (status !== 404) console.error(`お知らせを既読にできませんでした（${status}）`);
          refresh();
        })
        .catch((e: unknown) => {
          console.error("お知らせを既読にできませんでした", e);
          if (user !== userRef.current) return;
          updateMarks((prev) => ({ ...prev, pending: removePending(prev) }));
          refresh();
        });
    },
    [refresh, updateMarks],
  );

  const markAllRead = useCallback(async (): Promise<MarkAllReadResult> => {
    const user = userRef.current;
    generation.current++;
    setCount(0);
    let unauthorized = false;
    try {
      const res = await client.api.notifications["read-all"].$post();
      const status: number = res.status;
      if (status === 401) {
        unauthorized = true;
        return "unauthorized";
      }
      if (!res.ok) throw new Error(`API が ${status} を返しました`);
      return "ok";
    } finally {
      // 成功しても失敗しても、正しい数字を取り直す（401 のときは数字を 0 のままにし、それ以上は何もしない）
      if (!unauthorized && user !== null && user === userRef.current) refresh();
    }
  }, [refresh]);

  const value = useMemo(
    () => ({
      count,
      isMarked: (id: string) => marks.pending.has(id) || marks.done.has(id),
      markRead,
      markAllRead,
    }),
    [count, marks, markRead, markAllRead],
  );
  return <UnreadCountContext value={value}>{children}</UnreadCountContext>;
}

export function useUnreadCount(): UnreadCountState {
  const value = useContext(UnreadCountContext);
  if (!value) throw new Error("useUnreadCount は UnreadCountProvider の中で使ってください");
  return value;
}
