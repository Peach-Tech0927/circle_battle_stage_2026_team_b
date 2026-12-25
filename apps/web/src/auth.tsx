import { meResponseSchema, type User } from "@app/shared";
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
  /**
   * 表示を「確認中」に戻さずに、ログイン中のユーザーを読み直す。
   * me はページを開いたときに読むだけなので、使っているあいだに運営にされたことを知りたいときに呼ぶ。
   * 失敗したら何もしない（いまの me を残す）。返す Promise は、成功でも失敗でも、終わったら解決する。
   * 読み直しの途中でもう一度呼ばれたら、新しく送らず、進行中のものと同じ Promise を返す
   */
  refresh: () => Promise<void>;
  /** ログアウトする。失敗したら例外を投げ、ログイン状態は変えない */
  logout: () => Promise<void>;
  /**
   * すべての端末からログアウトする（この端末も）。成功したらログアウトしたときと同じ状態にする。
   * 失敗したら例外を投げ（401 は UnauthorizedError）、ログイン状態は変えない
   */
  logoutAll: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

/** ログイン中のユーザーを API から読む。未ログインなら null */
async function fetchMe(): Promise<User | null> {
  const res = await client.api.auth.me.$get();
  if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
  return meResponseSchema.parse(await res.json()).user;
}

/** ログイン中のユーザーを調べて、アプリ全体から使えるようにする */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ state: "loading" });
  /** 数字を変えると、下の useEffect がもう一度動いて、ログイン状態を確認し直す */
  const [reloadCount, setReloadCount] = useState(0);
  /**
   * ログイン状態の番号。ログアウトと reload で進め、それより前に始めた refresh の応答を捨てる
   * （ログアウトのあとに届いた古い応答で、ログイン中に戻らないように）
   */
  const generation = useRef(0);
  /**
   * 進行中の refresh。重ねて送ると、先のものの応答を捨てるか、古い応答で上書きするかになり、
   * 先に呼んだ側が「終わった」と受け取った時点で新しい応答がまだ届いていないことがある。そこで 1 つにまとめる
   */
  const refreshing = useRef<{ generation: number; promise: Promise<void> } | null>(null);

  useEffect(() => {
    // 古い確認の結果が、あとから届いて新しい状態を上書きしないようにする
    let ignore = false;
    fetchMe()
      .then((user) => {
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
    generation.current++;
    setStatus({ state: "loading" });
    setReloadCount((n) => n + 1);
  }, []);

  const refresh = useCallback(() => {
    const current = generation.current;
    // ログアウトや reload より前に始めたものは、応答を捨てるので使い回さない
    if (refreshing.current?.generation === current) return refreshing.current.promise;
    const promise = fetchMe()
      .then((user) => {
        if (generation.current === current) setStatus({ state: "ready", me: user });
      })
      .catch(() => {
        // 読み直しは付け足しの処理なので、失敗しても画面には出さず、いまの me のまま続ける
      })
      .finally(() => {
        // ログアウトなどのあとに新しく始めたものがあれば、そちらの記録は残す
        if (refreshing.current?.promise === promise) refreshing.current = null;
      });
    refreshing.current = { generation: current, promise };
    return promise;
  }, []);

  const logout = useCallback(async () => {
    const res = await client.api.auth.logout.$post();
    // 失敗したのに「ログアウトした」ように見せない（429 は RateLimitedError にして、画面で少し待つよう案内する）
    if (!res.ok) throw responseError(res.status);
    generation.current++;
    setStatus({ state: "ready", me: null, loggedOut: true });
  }, []);

  const logoutAll = useCallback(async () => {
    const res = await client.api.auth["logout-all"].$post();
    if (!res.ok) throw responseError(res.status);
    generation.current++;
    setStatus({ state: "ready", me: null, loggedOut: true });
  }, []);

  const value = useMemo(
    () => ({
      status,
      me: status.state === "ready" ? status.me : null,
      loggedOut: status.state === "ready" && status.loggedOut === true,
      reload,
      refresh,
      logout,
      logoutAll,
    }),
    [status, reload, refresh, logout, logoutAll],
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
