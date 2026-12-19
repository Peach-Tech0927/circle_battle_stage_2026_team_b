import {
  type EncounterGrantsResponse,
  type PublicUser,
  encounterGrantsResponseSchema,
  pointCursorSchema,
} from "@app/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { Button } from "../components/Button";
import { Points } from "../components/Points";
import { displayName } from "../format";
import { useUnreadCount } from "../unreadCount";
import { usePolling } from "../usePolling";

// ホームのお祝いのカード。運営が出会いのポイントを付けたら、5 秒以内にホームのみんなの獲得とランキングの上へ出す（docs/encounter-design.html の「メンバー: ホームのお祝い」）。
// どこまで見たかは「閉じる」を押したときの最後の行の cursor で表し、ブラウザ（localStorage）にユーザーごとに覚える。

/** 見た位置を覚えるキー。同じブラウザで別の人がログインしても混ざらないよう、ユーザーの ID を入れる */
export function encounterSeenKey(userId: string): string {
  return `momopo:encounter-seen:${userId}`;
}

/**
 * 覚えた見た位置を読む。localStorage が使えないブラウザや、形の合わない値（手で書き換えたなど）は「覚えていない」として扱う。
 * 形の合わない値を after に付けると、API が毎回 400 を返し、お祝いがずっと出なくなるため
 */
function readSeen(key: string): string | null {
  try {
    return validSeen(window.localStorage.getItem(key));
  } catch {
    return null;
  }
}

function validSeen(value: string | null): string | null {
  return value !== null && pointCursorSchema.safeParse(value).success ? value : null;
}

/**
 * 見た位置を覚える。localStorage が使えないブラウザでは覚えられず、次に開いたときにまた出るが、害は無いのでそのままにする。
 * 開いているあいだは、画面の state に持った位置で聞くので、閉じたカードがすぐ出直すことはない
 */
function writeSeen(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // 覚えられなくても、閉じる操作は続ける
  }
}

/** 会った相手を、重ならないように並べる（同じ人と別の日に会った分は、1 人として数える） */
function uniquePeers(peers: PublicUser[]): PublicUser[] {
  const seen = new Set<string>();
  return peers.filter((peer) => {
    if (seen.has(peer.id)) return false;
    seen.add(peer.id);
    return true;
  });
}

/** 「◯◯ さんと会いました」。2〜3 人は読点でつなぎ、4 人以上は 2 人の名前と残りの人数にまとめる */
function metSentence(peers: PublicUser[]): string {
  const names = uniquePeers(peers).map((peer) => `${displayName(peer)} さん`);
  if (names.length >= 4) {
    return `${names[0]}、${names[1]}、ほか ${names.length - 2} 人と会いました`;
  }
  return `${names.join("、")}と会いました`;
}

/** 紙吹雪 1 枚の、横の位置・降り始めるまでの時間・色。色は index.css のテーマの名前で書く */
const CONFETTI = [
  { left: "4%", delay: 0, color: "bg-pink-300" },
  { left: "11%", delay: 220, color: "bg-butter-300" },
  { left: "18%", delay: 80, color: "bg-mint-300" },
  { left: "26%", delay: 300, color: "bg-pink-400" },
  { left: "33%", delay: 140, color: "bg-pink-300" },
  { left: "41%", delay: 40, color: "bg-mint-300" },
  { left: "49%", delay: 260, color: "bg-butter-300" },
  { left: "57%", delay: 100, color: "bg-pink-400" },
  { left: "64%", delay: 200, color: "bg-mint-300" },
  { left: "72%", delay: 20, color: "bg-pink-300" },
  { left: "79%", delay: 280, color: "bg-butter-300" },
  { left: "86%", delay: 120, color: "bg-pink-400" },
  { left: "93%", delay: 180, color: "bg-mint-300" },
];

/**
 * 上から降る紙吹雪。カードが出たときに作られ、1 回だけ降って消える（animate-confetti は index.css）。
 * カードが出ているあいだは作り直さないので、行が足されても降り直さない。
 * 動きを減らす設定の人には出さない。飾りなので、読み上げには出さない
 */
function Confetti() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 hidden motion-safe:block"
    >
      {CONFETTI.map((piece) => (
        <span
          key={piece.left}
          className={`absolute -top-3 h-3 w-2 rounded-sm opacity-0 motion-safe:animate-confetti ${piece.color}`}
          style={{ left: piece.left, animationDelay: `${piece.delay}ms` }}
        />
      ))}
    </div>
  );
}

export function EncounterCelebration({
  onNewGrants,
  onFocusLost,
}: {
  /** 出している行の集合が変わったとき（新しい付与が届いた・運営が取り消した）。ホームのみんなの獲得と今週のランキングを読み直す */
  onNewGrants: () => void;
  /** カードの中にフォーカスがあるままカードが消え、フォーカスが行き場をなくしたとき。ホームでは、ページの見出しへフォーカスを移す */
  onFocusLost: () => void;
}) {
  const me = useMe();
  const storageKey = encounterSeenKey(me.id);
  const [seen, setSeen] = useState(() => readSeen(storageKey));

  // 見た位置が変わったら作り直す。usePolling はそれより前の応答を捨て、すぐ聞き直す（閉じたカードが古い応答で出直さない）
  const fetchGrants = useCallback(async (): Promise<EncounterGrantsResponse> => {
    const res = await client.api.me["encounter-grants"].$get({
      query: seen === null ? {} : { after: seen },
    });
    if (!res.ok) throw responseError(res.status);
    return encounterGrantsResponseSchema.parse(await res.json());
  }, [seen]);

  /** カードの囲み。消える直前に、フォーカスがこの中（「閉じる」）にあったかを見る */
  const card = useRef<HTMLDivElement>(null);
  /** カードが消える直前に、フォーカスがカードの中にあったか */
  const focusInCard = useRef(false);
  /** カードが消えうる描き替えの前に呼ぶ。消えたあとではボタンが DOM に無く、フォーカスがどこにあったか分からないため */
  const rememberFocus = useCallback(() => {
    focusInCard.current = card.current?.contains(document.activeElement) ?? false;
  }, []);

  // 閉じるまでは見た位置が進まず、同じ行が 5 秒ごとに返るので、変わったかはいま出している行の ID の集合と比べる。
  // 増えた（新しい付与）ときだけでなく、減った（運営が取り消した）ときも、みんなの獲得とランキングが変わるので読み直す
  const shownIds = useRef(new Set<string>());
  // 付与と同じときに、ベルの通知（出会いのポイントが付いた）も作られる。新しい付与が届いたら、ベルの未読の件数も取り直す。
  // 最初の応答では取り直さない（ページを開いたときに、未読の件数も取り直しているため）
  const { refreshCount } = useUnreadCount();
  const received = useRef(false);
  const { state } = usePolling(fetchGrants, {
    onUpdate: (data) => {
      // この応答でカードが消えるときに備え、描き替える前のフォーカスの場所を控える
      rememberFocus();
      const ids = new Set(data.items.map((item) => item.id));
      const added = [...ids].some((id) => !shownIds.current.has(id));
      const changed = added || ids.size !== shownIds.current.size;
      shownIds.current = ids;
      if (changed) onNewGrants();
      if (added && received.current) refreshCount();
      received.current = true;
    },
  });

  /**
   * 見た位置を進める（このタブで閉じた・ほかのタブで閉じた）。進めた位置より前の行は返らなくなるが、
   * 取り消されたわけではないので、出していた行の ID を忘れておき、「減った」として読み直さないようにする
   */
  const moveSeen = useCallback(
    (next: string | null) => {
      // 見た位置を進めるとカードが消えるので、描き替える前のフォーカスの場所を控える
      rememberFocus();
      shownIds.current = new Set();
      setSeen(next);
    },
    [rememberFocus],
  );

  // 同じ人がタブを 2 つ開いているとき、片方で閉じたら、もう片方も消す
  useEffect(() => {
    function onStorage(e: StorageEvent) {
      if (e.key === storageKey) moveSeen(validSeen(e.newValue));
    }
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storageKey, moveSeen]);

  // いちばん新しい応答の items をそのまま出す。空になったら（運営が取り消したなど）カードを消す
  const items = state.status === "ok" ? state.data.items : [];
  const visible = items.length > 0;

  // カードが消えると、「閉じる」にあったフォーカスは body に落ちるので、ページの見出しへ移す（onFocusLost）。
  // 「閉じる」を押したときだけでなく、運営の取り消しやほかのタブで閉じたときも同じ。
  // 消えた時点ではボタンがもう無いので、消える前に控えた場所（rememberFocus）で決める。
  // フォーカスがカードの外にあったときは動かさない
  // クリックでボタンにフォーカスが付かないブラウザ（Safari など）でも、押して消えたときは移す
  const closing = useRef(false);
  useEffect(() => {
    if (visible) return;
    const hadFocus = focusInCard.current || closing.current;
    focusInCard.current = false;
    closing.current = false;
    const active = document.activeElement;
    if (hadFocus && (active === null || active === document.body)) onFocusLost();
  }, [visible, onFocusLost]);

  function close() {
    const last = items.at(-1);
    if (!last) return;
    closing.current = true;
    writeSeen(storageKey, last.cursor);
    moveSeen(last.cursor);
  }

  const total = items.reduce((sum, item) => sum + item.points, 0);

  return (
    // 読み上げへの通知（role="status"）は常に置いておき、中身だけを変える（出た瞬間に囲みごと差し込むと、読まれないことがあるため）。
    // カードが無いあいだは、場所を取らないよう見えなくしておく
    <div
      ref={card}
      className={
        visible ? "relative overflow-hidden rounded-[2rem] bg-butter-100 p-5 sm:p-7" : "sr-only"
      }
    >
      {visible && <Confetti />}
      <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        {/* 「閉じる」は通知の中に入れない（ボタンまで通知として読まれ、操作の場所として分かりにくいため）。フォーカスは動かさない */}
        <div role="status" className="flex min-w-0 flex-col gap-2">
          {visible && (
            <>
              <h2 className="text-sm font-bold text-butter-800">出会いのポイントが届きました</h2>
              <p className="text-lg font-black break-all sm:text-xl">
                {metSentence(items.map((item) => item.peer))}
              </p>
              <p>
                <span className="inline-block rounded-full bg-white px-3 py-1 font-num text-xl font-semibold text-pink-800">
                  <Points value={total} signed />
                </span>
              </p>
            </>
          )}
        </div>
        {visible && (
          <div className="shrink-0">
            <Button variant="outline" size="sm" onClick={close}>
              閉じる
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
