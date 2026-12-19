import { meResponseSchema, type User } from "@app/shared";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { client, responseError } from "./api";

/**
 * ログイン状態。
 *   loading … まだ確認中
 *   error   … 確認に失敗した（通信できない、サーバーのエラーなど）。「未ログイン」とは区別する
 *   ready   … 確認できた。me が null なら未ログイン。loggedOut は、この画面でログアウトして未ログインになったとき true
 */
type Status =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; me: User | null; loggedOut?: boolean };

type AuthState = {
  status: Status;
  /** ログイン中のユーザー。確認中・確認失敗・未ログインのときは null */
  me: User | null;
  /**
   * 自分でログアウトして未ログインになったか。ログインページへ移すときに、いまの場所を戻り先（next）に載せるかを決める
   * （ログインの期限切れなら載せ、ログアウトなら載せない）
   */
  loggedOut: boolean;
  /** ログイン状態を確認し直す */
  reload: () => void;
  /** ログアウトする。失敗したら例外を投げ、ログイン状態は変えない */
  logout: () => Promise<void>;
  /**
   * すべての端末からログアウトする（この端末も）。成功したらログアウトしたときと同じ状態にする。
   * 失敗したら例外を投げ（401 は UnauthorizedError）、ログイン状態は変えない
   */
  logoutAll: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

/** ログイン中のユーザーを調べて、アプリ全体から使えるようにする */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ state: "loading" });
  /** 数字を変えると、下の useEffect がもう一度動いて、ログイン状態を確認し直す */
  const [reloadCount, setReloadCount] = useState(0);

  useEffect(() => {
    // 古い確認の結果が、あとから届いて新しい状態を上書きしないようにする
    let ignore = false;
    client.api.auth.me
      .$get()
      .then(async (res) => {
        if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
        const { user } = meResponseSchema.parse(await res.json());
        if (!ignore) setStatus({ state: "ready", me: user });
      })
      .catch(() => {
        if (!ignore) setStatus({ state: "error" });
      });
    return () => {
      ignore = true;
    };
  }, [reloadCount]);

  // 「確認中」にするのは、確認し直すと決めたこの時点で行う。
  // 最初の確認は、status の初期値がすでに「確認中」になっている
  const reload = useCallback(() => {
    setStatus({ state: "loading" });
    setReloadCount((n) => n + 1);
  }, []);

  const logout = useCallback(async () => {
    const res = await client.api.auth.logout.$post();
    // 失敗したのに「ログアウトした」ように見せない（429 は RateLimitedError にして、画面で少し待つよう案内する）
    if (!res.ok) throw responseError(res.status);
    setStatus({ state: "ready", me: null, loggedOut: true });
  }, []);

  const logoutAll = useCallback(async () => {
    const res = await client.api.auth["logout-all"].$post();
    if (!res.ok) throw responseError(res.status);
    setStatus({ state: "ready", me: null, loggedOut: true });
  }, []);

  const value = useMemo(
    () => ({
      status,
      me: status.state === "ready" ? status.me : null,
      loggedOut: status.state === "ready" && status.loggedOut === true,
      reload,
      logout,
      logoutAll,
    }),
    [status, reload, logout, logoutAll],
  );
  return <AuthContext value={value}>{children}</AuthContext>;
}

export function useAuth(): AuthState {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth は AuthProvider の中で使ってください");
  return value;
}

/** ログイン済みのページの中で使う。必ずユーザーが返る */
export function useMe(): User {
  const { me } = useAuth();
  if (!me) throw new Error("useMe はログインが必要なページの中で使ってください");
  return me;
}
