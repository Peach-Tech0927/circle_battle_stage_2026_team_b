import { APP_NAME } from "@app/shared";
import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useMatch, useNavigate } from "react-router";
import { RATE_LIMITED_MESSAGE, RateLimitedError } from "../api";
import { useAuth } from "../auth";
import { displayName } from "../format";
import { usePendingSubmissions } from "../pendingSubmissions";
import { Avatar } from "./Avatar";
import { Badge } from "./Badge";
import { Button, focusRing } from "./Button";
import { CountBadge } from "./CountBadge";
import { Notice } from "./Notice";
import { NotificationBell } from "./NotificationBell";

// 全ページ共通の枠。上にヘッダー（ロゴ、ページへのリンク、ログイン中の人、画面の切り替え、ログアウト）を置く。
// いちばん先頭には、キーボードの利用者がヘッダーを飛ばして本文へ移れるリンク（スキップリンク）を置く。

/**
 * 主なページへのリンク 1 つ（メンバー画面・運営画面のナビ）。いまのページはピンクで塗り、aria-current でも伝える。
 * 運営のナビは 6 項目あるので、narrow で狭い画面の左右の余白を詰める。sm より狭い画面では、3 つずつ 2 段に並べる（幅 320px で横にはみ出さないようにする）
 */
function NavLink({
  to,
  current,
  narrow = false,
  count = 0,
  children,
}: {
  to: string;
  current: boolean;
  /** 項目の多いナビ用。狭い画面で左右の余白を詰める */
  narrow?: boolean;
  /** 対応を待っている件数。1 件以上なら右上に数字の丸を出し、名前を「承認待ち（3 件）」にする */
  count?: number;
  children: string;
}) {
  return (
    <li className="flex-1 lg:flex-none">
      <Link
        to={to}
        aria-label={count > 0 ? `${children}（${count} 件）` : undefined}
        aria-current={current ? "page" : undefined}
        className={`relative flex min-h-11 items-center justify-center rounded-full text-sm whitespace-nowrap ${
          narrow ? "px-1.5 sm:px-3 lg:px-5" : "px-3 min-[400px]:px-5"
        } ${focusRing} ${
          current
            ? "bg-pink-300 font-bold text-pink-900"
            : "font-medium text-ink-muted hover:bg-sand-50 hover:text-ink"
        }`}
      >
        {children}
        <CountBadge count={count} className="-top-0.5 right-0 ring-white" />
      </Link>
    </li>
  );
}

export function Layout() {
  const { me, logout } = useAuth();
  const { count: pendingSubmissions } = usePendingSubmissions();
  const navigate = useNavigate();
  const location = useLocation();
  const main = useRef<HTMLElement>(null);
  /**
   * ログアウトに失敗したときの場所（location.key）。別のページへ移ったら、エラーは消す。
   * 比べるだけで出し分けると、「戻る」で同じ key の場所に戻ったときに古いエラーがまた出るので、場所が変わった描画のうちに消しておく
   */
  const [logoutFailedAt, setLogoutFailedAt] = useState<string | null>(null);
  if (logoutFailedAt !== null && logoutFailedAt !== location.key) setLogoutFailedAt(null);
  /** 失敗が 429（操作が多すぎる）だったか。そのときは少し待つよう案内する */
  const [logoutRateLimited, setLogoutRateLimited] = useState(false);
  // 応答を待つあいだに別のページへ移っていても、失敗が返った時点の場所に出せるよう、いまの場所を控えておく
  const currentKey = useRef(location.key);
  useEffect(() => {
    currentKey.current = location.key;
  }, [location.key]);
  const logoutFailed = logoutFailedAt === location.key;
  // ページの出し分け（App.tsx）と同じ決まりで判定する。運営でない人が運営の画面の URL を開くと、App.tsx の RequireAdmin が
  // 運営かどうかを確かめ直すあいだはその URL のままなので、運営だと分かるまでは運営用の表示にしない
  const onAdminPath = useMatch("/admin/*") !== null;
  const inAdmin = onAdminPath && me?.isAdmin === true;
  const onTasks = useMatch("/tasks/*") !== null;
  const onRanking = useMatch("/ranking") !== null;
  const onMe = useMatch("/me") !== null;
  // 運営画面のナビの現在地。タスクは、一覧・作成・参加者のどれでも「タスク」にいるものとする
  const onAdminHome = useMatch("/admin") !== null;
  const onAdminSubmissions = useMatch("/admin/submissions") !== null;
  const onAdminTasks = useMatch("/admin/tasks/*") !== null;
  const onAdminMembers = useMatch("/admin/members") !== null;
  const onAdminDevices = useMatch("/admin/devices") !== null;
  const onAdminEncounters = useMatch("/admin/encounters") !== null;
  // 横にランキングの小窓を並べるホーム・タスク一覧と、急上昇を 3 列に並べるランキングは広く、それ以外は読みやすい幅に絞る
  // （フックは毎回同じ順に呼ぶ必要があるので、|| でつながず先に呼んでおく）
  const onHome = useMatch("/") !== null;
  const onTaskList = useMatch("/tasks") !== null;
  const wide = onHome || onTaskList || onRanking;

  async function onLogout() {
    setLogoutFailedAt(null);
    try {
      await logout();
      navigate("/login");
    } catch (e) {
      // 利用者には決まった文だけを見せ、詳しい原因は開発者ツールに残す
      console.error("ログアウトに失敗しました", e);
      setLogoutRateLimited(e instanceof RateLimitedError);
      setLogoutFailedAt(currentKey.current);
    }
  }

  return (
    <div className="min-h-screen">
      {/* ふだんは隠し、フォーカスが来たときだけ左上に出す。押したら本文（main）へフォーカスを移す。
          URL に #main を付けないよう、移動はさせない（ログイン後の戻り先 next に #main が載るのを避ける） */}
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          main.current?.focus();
        }}
        className={`sr-only rounded-full bg-pink-300 font-bold text-pink-900 focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:px-5 focus:py-2.5 ${focusRing}`}
      >
        本文へ移動
      </a>
      <header className="mx-auto max-w-6xl px-4 pt-4 sm:px-8 sm:pt-5">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <div className="flex items-center gap-2">
            {/* ロゴはいまいる画面のホームへ戻る。運営画面では運営のホーム、それ以外ではメンバー画面のホームへ移す */}
            <Link
              to={inAdmin ? "/admin" : "/"}
              className={`flex items-center gap-2 rounded-full pr-2 text-lg font-black text-ink ${focusRing}`}
            >
              {/* 隣にアプリ名があるので、ロゴは読み上げない */}
              <img src="/logo.png" alt="" width={36} height={36} className="size-9" />
              {/* 狭い画面ではロゴだけを見せ、アプリ名は読み上げにだけ使う（ヘッダーを 2 段に収めるため） */}
              <span className="sr-only sm:not-sr-only">{APP_NAME}</span>
            </Link>
            {/* いま運営画面にいることを、色だけでなく言葉でも伝える */}
            {inAdmin && <Badge>運営画面</Badge>}
          </div>

          {/* 主なページへのリンク。メンバー画面ではメンバー用、運営画面では運営用のリンクを、同じ位置に同じ形で出す
              （読み上げでは「メイン」と「運営」の名前で区別する）。
              lg より狭い画面ではヘッダーの 2 段目に横いっぱいで並べる。そのとき見た目はアカウントの操作が先になるが、
              キーボードで使う人の多い広い画面の並び（ロゴ → ナビ → アカウント）に、HTML の順を合わせている */}
          {me && (
            <nav
              aria-label={inAdmin ? "運営" : "メイン"}
              className={
                // 運営のナビは 6 項目あり、ロゴ・アカウントと 1 行には収まらないので、どの幅でも 2 段目に置く（lg からは中央に寄せる）
                inAdmin
                  ? "order-last w-full"
                  : "order-last w-full lg:order-none lg:mx-auto lg:w-auto"
              }
            >
              <ul
                className={`gap-1 bg-white p-1 shadow-soft ${
                  inAdmin
                    ? "grid grid-cols-3 rounded-3xl sm:flex sm:rounded-full lg:mx-auto lg:w-fit"
                    : "flex rounded-full"
                }`}
              >
                {inAdmin ? (
                  <>
                    <NavLink to="/admin" current={onAdminHome} narrow>
                      ホーム
                    </NavLink>
                    <NavLink
                      to="/admin/submissions"
                      current={onAdminSubmissions}
                      narrow
                      count={pendingSubmissions ?? 0}
                    >
                      承認待ち
                    </NavLink>
                    <NavLink to="/admin/tasks" current={onAdminTasks} narrow>
                      タスク
                    </NavLink>
                    <NavLink to="/admin/members" current={onAdminMembers} narrow>
                      メンバー
                    </NavLink>
                    <NavLink to="/admin/devices" current={onAdminDevices} narrow>
                      デバイス
                    </NavLink>
                    <NavLink to="/admin/encounters" current={onAdminEncounters} narrow>
                      出会い
                    </NavLink>
                  </>
                ) : (
                  <>
                    <NavLink to="/tasks" current={onTasks}>
                      タスク
                    </NavLink>
                    <NavLink to="/ranking" current={onRanking}>
                      ランキング
                    </NavLink>
                    <NavLink to="/me" current={onMe}>
                      マイページ
                    </NavLink>
                  </>
                )}
              </ul>
            </nav>
          )}

          {me && (
            <nav aria-label="アカウント" className="ml-auto flex items-center gap-1 sm:gap-2">
              {/* お知らせのベル。メンバー画面と運営画面の両方で、アカウントの並びの先頭に置く */}
              <NotificationBell />
              {/* 運営の人にだけ、画面の切り替えを出す。本当の権限チェックは API 側で行っている。
                  運営はこのリンクのぶん並びが長いので、幅 400px 未満では、このリンク・アイコン・ログアウトの左右の余白を詰める
                  （幅 320px で横にはみ出さないようにする。メンバーの並びは詰めなくても収まる） */}
              {me.isAdmin && (
                <Link
                  to={inAdmin ? "/" : "/admin"}
                  className={`flex min-h-9 items-center rounded-full bg-pink-100 px-3.5 text-sm font-bold whitespace-nowrap text-pink-800 hover:bg-pink-200 max-[399px]:px-2 ${focusRing}`}
                >
                  {inAdmin ? "メンバー画面へ" : "運営画面へ"}
                </Link>
              )}
              <span
                className={`flex min-w-0 items-center gap-2 pl-1 ${me.isAdmin ? "max-[399px]:pl-0" : ""}`}
              >
                <Avatar url={me.avatarUrl} name={displayName(me)} />
                {/* 狭い画面ではアイコンだけを見せ、名前は読み上げにだけ使う */}
                {/* lg:not-sr-only は overflow を戻すので、省略（truncate）は内側の要素に付ける */}
                <span className="sr-only lg:not-sr-only">
                  <span className="block max-w-40 truncate text-sm font-bold">
                    {displayName(me)}
                  </span>
                </span>
                <span className="sr-only">としてログイン中</span>
              </span>
              <Button
                variant="text"
                size="sm"
                onClick={onLogout}
                className={`min-w-0 ${me.isAdmin ? "max-[399px]:px-1.5" : ""}`}
              >
                ログアウト
              </Button>
            </nav>
          )}
        </div>
      </header>

      {/* スキップリンクからプログラムでフォーカスするだけの要素なので、枠は出さない */}
      <main
        id="main"
        ref={main}
        tabIndex={-1}
        className={`mx-auto flex flex-col gap-6 px-4 pt-6 pb-16 outline-none sm:px-8 sm:pt-8 ${
          wide ? "max-w-6xl" : "max-w-3xl"
        }`}
      >
        {logoutFailed && (
          <Notice kind="error" title="ログアウトできませんでした">
            {logoutRateLimited
              ? `まだログインしたままです。${RATE_LIMITED_MESSAGE}`
              : "まだログインしたままです。もう一度お試しください。"}
          </Notice>
        )}
        <Outlet />
      </main>
    </div>
  );
}
