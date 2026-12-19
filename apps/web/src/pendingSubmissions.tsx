import { adminSubmissionCountResponseSchema } from "@app/shared";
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
import { useLocation, useMatch } from "react-router";
import { client } from "./api";
import { useAuth } from "./auth";

// 承認待ちの件数（運営のナビの「承認待ち」の数字と、運営のホームの文。#78）。
// ナビ（Layout）とホームの両方で使い、承認などの操作（useAdminAction）のあとに取り直すので、Layout の外側で 1 つだけ持つ。

type PendingSubmissions = {
  /** 承認待ちの件数。まだ読めていない・運営の画面にいないなら null */
  count: number | null;
  /** 取り直す。承認・差し戻しなどの操作のあとに呼ぶ（同じページのままなので、移動では取り直されないため） */
  refresh: () => void;
};

// 既定値は、件数を出さず、取り直しもしない（ページだけを表示するテストでは Provider の外で使う）
const PendingSubmissionsContext = createContext<PendingSubmissions>({
  count: null,
  refresh: () => {},
});

/**
 * 取り直すとき: 運営の画面を開いた・移ったとき、タブが見える状態に戻ったとき、運営の操作のあと。
 * メンバーと、メンバー画面にいる運営では読まない。
 * 失敗しても画面にはエラーを出さず、前の数字を残す（読み込みの失敗は、開いているページ自身が伝える）
 */
export function PendingSubmissionsProvider({ children }: { children: ReactNode }) {
  const { me } = useAuth();
  const location = useLocation();
  const inAdmin = useMatch("/admin/*") !== null;
  /** 読んでよい人の ID。運営の画面にいる運営だけ */
  const adminId = me?.isAdmin && inAdmin ? me.id : null;
  const [count, setCount] = useState<number | null>(null);
  // 運営の画面を離れた・別の人に替わったら、その描画のうちに前の数字を捨てる
  const [owner, setOwner] = useState<string | null>(adminId);
  if (owner !== adminId) {
    setOwner(adminId);
    setCount(null);
  }
  /** 最後に始めた読み込みの番号。それより前の応答は使わない */
  const generation = useRef(0);

  const refresh = useCallback(() => {
    // 運営の画面を離れたときも番号を進め、離れる前に送った読み込みの応答を捨てる
    const sent = ++generation.current;
    if (adminId === null) return;
    client.api.admin.submissions.count
      .$get()
      .then(async (res) => {
        // 401・403 は型に出てこないので、number に広げて見る
        const status: number = res.status;
        if (!res.ok) throw new Error(`API が ${status} を返しました`);
        const body = adminSubmissionCountResponseSchema.parse(await res.json());
        if (sent === generation.current) setCount(body.count);
      })
      .catch((e: unknown) => {
        if (sent === generation.current) console.error("承認待ちの件数を読み込めませんでした", e);
      });
  }, [adminId]);

  useEffect(() => {
    refresh();
  }, [location.key, refresh]);

  useEffect(() => {
    function onVisible() {
      if (document.visibilityState === "visible") refresh();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [refresh]);

  const value = useMemo(() => ({ count, refresh }), [count, refresh]);
  return <PendingSubmissionsContext value={value}>{children}</PendingSubmissionsContext>;
}

export function usePendingSubmissions(): PendingSubmissions {
  return useContext(PendingSubmissionsContext);
}
