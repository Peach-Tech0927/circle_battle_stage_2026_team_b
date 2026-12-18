import { Button } from "./Button";
import { Notice } from "./Notice";

// 読み込み中と、読み込みに失敗したときの表示。どの画面も同じ言い方にする。

export function Loading({ label = "読み込み中…" }: { label?: string }) {
  return (
    <p role="status" className="text-std-16N-170">
      {label}
    </p>
  );
}

/** 読み込みに失敗したことと、やり直しのボタンを出す */
export function LoadError({ title, onRetry }: { title: string; onRetry: () => void }) {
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

/** 一覧の下に置く「もっと見る」。続きがなければ何も出さない */
export function LoadMore({
  hasMore,
  loading,
  error,
  onLoadMore,
}: {
  hasMore: boolean;
  loading: boolean;
  error: boolean;
  onLoadMore: () => void;
}) {
  if (!hasMore) return null;
  return (
    <div className="flex w-full flex-col items-start gap-3">
      {error && (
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
