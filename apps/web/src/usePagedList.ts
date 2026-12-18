import { useCallback, useEffect, useRef, useState } from "react";
import { failureOf, type LoadFailure } from "./api";

/** 続きを取る API の応答の形（タイムラインと獲得履歴で共通） */
export type Page<T> = { items: T[]; nextCursor: string | null };

/**
 * 「もっと見る」で続きを足していく一覧。タイムライン・自分の履歴・ほかの人の履歴で使う。
 * 最初のページは呼び出し側で読み込んで渡す（マイページなどは、ほかの項目と一緒に 1 回で返るため）。
 *   - 続きを待っているあいだは、もう一度押されても送らない（state の反映を待たず ref で止める）
 *   - 足すときは行の ID で重複を除く
 *   - 送ったときと違う続きを待つ状態になっていたら、遅れて届いた応答は捨てる
 */
export function usePagedList<T extends { id: string }>(
  first: Page<T>,
  fetchPage: (cursor: string) => Promise<Page<T>>,
) {
  const [page, setPage] = useState<Page<T>>(first);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<LoadFailure | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);

  // 画面を離れたあとに届いた応答で、state を書き換えない
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const loadMore = useCallback(async () => {
    const cursor = page.nextCursor;
    if (inFlight.current || cursor === null) return;
    inFlight.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const next = await fetchPage(cursor);
      if (!mounted.current) return;
      setPage((prev) => {
        if (prev.nextCursor !== cursor) return prev;
        const seen = new Set(prev.items.map((item) => item.id));
        return {
          items: [...prev.items, ...next.items.filter((item) => !seen.has(item.id))],
          nextCursor: next.nextCursor,
        };
      });
    } catch (e) {
      console.error("続きを読み込めませんでした", e);
      if (mounted.current) setError(failureOf(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setLoadingMore(false);
    }
  }, [page.nextCursor, fetchPage]);

  return { items: page.items, hasMore: page.nextCursor !== null, loadingMore, error, loadMore };
}
