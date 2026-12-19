import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type LoadFailure, RATE_LIMITED_MESSAGE } from "../api";
import { useAuth } from "../auth";
import { Button, focusRing } from "./Button";
import { Notice } from "./Notice";
import { focusPageTitle } from "./PageTitle";

// 読み込み中と、読み込みに失敗したときの表示。どの画面も同じ言い方にする。

/**
 * 読み込み中の丸と文。役割（role）は持たない。
 * Loading と、LoadMore の常設の status の中で使う（status の中に Loading を入れると、status が入れ子になるため）
 */
function LoadingIndicator({ label }: { label: string }) {
  return (
    <>
      {/* 動きを減らす設定の人には、回さずに丸だけを出す */}
      <span
        aria-hidden="true"
        className="size-4 rounded-full border-2 border-pink-200 border-t-pink-700 motion-safe:animate-spin"
      />
      {label}
    </>
  );
}

export function Loading({ label = "読み込み中…" }: { label?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-ink-muted">
      <LoadingIndicator label={label} />
    </p>
  );
}

/**
 * ログインの期限が切れた（API が 401 を返した）ときの表示。
 * 待ってやり直しても 401 が続くだけなので、ログインし直してもらう。
 * /login へ直接移ると、画面はまだログイン中のつもりなのでホームへ戻されてしまう。
 * そこでログイン状態を確かめ直し、未ログインと分かったら、いつもの仕組み（RequireUser）でログインページへ移す。
 * live・titleId・bodyId は Notice にそのまま渡す（フォーカスを移す囲みの中で使うときに、live region にせず、囲みから見出しと本文を指せるようにする）。
 * children は、本文に添える案内（ログインし直すと消えるものがあるときなど）
 */
export function SessionExpired({
  live = true,
  titleId,
  bodyId,
  children,
}: {
  live?: boolean;
  titleId?: string;
  bodyId?: string;
  children?: ReactNode;
}) {
  const { reload } = useAuth();
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <Notice
        kind="error"
        title="ログインの期限が切れました"
        live={live}
        titleId={titleId}
        bodyId={bodyId}
      >
        ログインし直してください。{children}
      </Notice>
      <Button variant="outline" size="sm" onClick={reload}>
        ログインし直す
      </Button>
    </div>
  );
}

/**
 * 読み込みに失敗したことと、やり直しのボタンを出す。401 のときは、ログインし直す案内にする。
 * 429（レート制限）のときは、本文を操作の結果と同じ「操作が多すぎます…」にする（GET は制限しないので、ふつうは出ない）。
 * やり直すと読み込み中に戻ってボタンが消えるので、押したら先にページの見出しへフォーカスを移す（body に落とさない）
 */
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
        {reason === "rate_limited"
          ? RATE_LIMITED_MESSAGE
          : "通信の状態か、サーバーに問題がある可能性があります。少し待ってから、もう一度お試しください。"}
      </Notice>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          focusPageTitle();
          onRetry();
        }}
      >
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
  // 続きを読もうとして 401 になったときも「もっと見る」が消えるので、同じくログインし直す案内へ移す
  const unauthorized = !finished && hasMore && error === "unauthorized";
  const expired = useRef<HTMLDivElement>(null);
  const expiredTitleId = useId();
  const expiredBodyId = useId();
  useEffect(() => {
    const active = document.activeElement;
    if (unauthorized && (active === null || active === document.body)) expired.current?.focus();
  }, [unauthorized]);

  if (finished) {
    return (
      <p ref={done} tabIndex={-1} className={`rounded-lg text-sm text-ink-muted ${focusRing}`}>
        すべて表示しました。
      </p>
    );
  }
  if (!hasMore) return null;
  // ログインし直すまで続きは読めないので、「もっと見る」の代わりに案内を出す
  if (error === "unauthorized") {
    return (
      // フォーカスを移す囲みなので、操作の結果（ActionResult）と同じく、名前と説明で読ませて live region は重ねない
      <div
        ref={expired}
        tabIndex={-1}
        role="group"
        aria-labelledby={expiredTitleId}
        aria-describedby={expiredBodyId}
        className={`w-full rounded-2xl ${focusRing}`}
      >
        <SessionExpired live={false} titleId={expiredTitleId} bodyId={expiredBodyId} />
      </div>
    );
  }
  return (
    <div className="flex w-full flex-col items-start gap-3">
      {error !== null && (
        <Notice kind="error" title="続きを読み込めませんでした">
          {error === "rate_limited"
            ? RATE_LIMITED_MESSAGE
            : "もう一度「もっと見る」を押してください。"}
        </Notice>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {/* 押せないボタンにするとフォーカスが外れるので、押せるまま、待っているあいだの送信は呼び出し側で止める */}
        <Button variant="outline" size="sm" onClick={onLoadMore} aria-busy={loading}>
          もっと見る
        </Button>
        {/* 読み込み中の知らせは、status を常に置いておき、中身だけを入れ替える（status ごと差し込むと読まれないことがあるため）。
            空のあいだは幅も高さも 0 なので、見た目のすき間はできない */}
        <p role="status" className="flex items-center gap-2 text-ink-muted">
          {loading && <LoadingIndicator label="読み込み中…" />}
        </p>
      </div>
    </div>
  );
}
