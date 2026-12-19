import { useEffect, useRef, useState } from "react";
import type { LoadFailure } from "../api";
import { useAuth } from "../auth";
import { Button, focusRing } from "./Button";
import { Notice } from "./Notice";

// 読み込み中と、読み込みに失敗したときの表示。どの画面も同じ言い方にする。

export function Loading({ label = "読み込み中…" }: { label?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-ink-muted">
      {/* 動きを減らす設定の人には、回さずに丸だけを出す */}
      <span
        aria-hidden="true"
        className="size-4 rounded-full border-2 border-pink-200 border-t-pink-700 motion-safe:animate-spin"
      />
      {label}
    </p>
  );
}

/**
 * ログインの期限が切れた（API が 401 を返した）ときの表示。
 * 待ってやり直しても 401 が続くだけなので、ログインし直してもらう。
 * /login へ直接移ると、画面はまだログイン中のつもりなのでホームへ戻されてしまう。
 * そこでログイン状態を確かめ直し、未ログインと分かったら、いつもの仕組み（RequireUser）でログインページへ移す
 */
export function SessionExpired() {
  const { reload } = useAuth();
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <Notice kind="error" title="ログインの期限が切れました">
        ログインし直してください。
      </Notice>
      <Button variant="outline" size="sm" onClick={reload}>
        ログインし直す
      </Button>
    </div>
  );
}

/** 読み込みに失敗したことと、やり直しのボタンを出す。401 のときは、ログインし直す案内にする */
export function LoadError({
  title,
  reason,
  onRetry,
}: {
  title: string;
  reason: LoadFailure;
  onRetry: () => void;
}) {
  if (reason === "unauthorized") return <SessionExpired />;
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <Notice kind="error" title={title}>
        通信の状態か、サーバーに問題がある可能性があります。少し待ってから、もう一度お試しください。
      </Notice>
      <Button variant="outline" size="sm" onClick={onRetry}>
        もう一度読み込む
      </Button>
    </div>
  );
}

/**
 * 一覧の下に置く「もっと見る」。最初から続きがなければ何も出さない。
 * 続きを読み切ってボタンが消えたら「すべて表示しました。」を出し、フォーカスが body に落ちていればそこへ移す
 * （押したボタンが消えると、キーボードや読み上げソフトの利用者がページの先頭からやり直しになるため）。
 * まだ続きがあるときは、ボタンが残るのでフォーカスもボタンに残る
 */
export function LoadMore({
  hasMore,
  loading,
  error,
  onLoadMore,
}: {
  hasMore: boolean;
  loading: boolean;
  error: LoadFailure | null;
  onLoadMore: () => void;
}) {
  // 続きがある状態で始まり、このあいだに読み切ったか。続きは増えないので、hasMore が true に戻ることはない
  const [startedWithMore] = useState(hasMore);
  const finished = startedWithMore && !hasMore;
  const done = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (finished && (active === null || active === document.body)) done.current?.focus();
  }, [finished]);

  if (finished) {
    return (
      <p ref={done} tabIndex={-1} className={`rounded-lg text-sm text-ink-muted ${focusRing}`}>
        すべて表示しました。
      </p>
    );
  }
  if (!hasMore) return null;
  // ログインし直すまで続きは読めないので、「もっと見る」の代わりに案内を出す
  if (error === "unauthorized") return <SessionExpired />;
  return (
    <div className="flex w-full flex-col items-start gap-3">
      {error === "failed" && (
        <Notice kind="error" title="続きを読み込めませんでした">
          もう一度「もっと見る」を押してください。
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {/* 押せないボタンにするとフォーカスが外れるので、押せるまま、待っているあいだの送信は呼び出し側で止める */}
        <Button variant="outline" size="sm" onClick={onLoadMore} aria-busy={loading}>
          もっと見る
        </Button>
        {loading && <Loading />}
      </div>
    </div>
  );
}
