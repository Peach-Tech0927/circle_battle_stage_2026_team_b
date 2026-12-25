import { loginPagePath } from "@app/shared";
import { useEffect, useRef, useState } from "react";
import { Navigate, Outlet, Route, Routes, useLocation } from "react-router";
import { useAuth } from "./auth";
import { Button } from "./components/Button";
import { Layout } from "./components/Layout";
import { Loading } from "./components/LoadState";
import { Notice } from "./components/Notice";
import { PageTitle, focusPageTitle } from "./components/PageTitle";
import { AdminDevicesPage } from "./pages/AdminDevicesPage";
import { AdminEncountersPage } from "./pages/AdminEncountersPage";
import { AdminHomePage } from "./pages/AdminHomePage";
import { AdminMembersPage } from "./pages/AdminMembersPage";
import { AdminNotificationFormPage } from "./pages/AdminNotificationFormPage";
import { AdminParticipantsPage } from "./pages/AdminParticipantsPage";
import { AdminQuizEditPage } from "./pages/AdminQuizEditPage";
import { AdminSubmissionDetailPage } from "./pages/AdminSubmissionDetailPage";
import { AdminSubmissionsPage } from "./pages/AdminSubmissionsPage";
import { AdminTaskEditPage, AdminTaskNewPage } from "./pages/AdminTaskNewPage";
import { AdminTasksPage } from "./pages/AdminTasksPage";
import { LoginPage } from "./pages/LoginPage";
import { MePage } from "./pages/MePage";
import { MemberHomePage } from "./pages/MemberHomePage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { NotificationDetailPage } from "./pages/NotificationDetailPage";
import { NotificationsPage } from "./pages/NotificationsPage";
import { RankingPage } from "./pages/RankingPage";
import { UserPage } from "./pages/UserPage";
import { TaskDetailPage } from "./pages/TaskDetailPage";
import { TasksPage } from "./pages/TasksPage";
import { PendingSubmissionsProvider } from "./pendingSubmissions";
import { UnreadCountProvider } from "./unreadCount";

// ページの一覧と、誰が開けるかの決まり。
//   /login    … 誰でも
//   /         … ログインした人（メンバー画面）
//   /tasks/*  … ログインした人（タスクの一覧・詳細。運営も参加できる）
//   /notifications/* … ログインした人（お知らせの一覧・詳細）
//   /admin/*  … 運営の人（運営画面。お知らせの作成・編集もここ）
// ここでの出し分けは見た目の整理で、本当の権限チェックは API 側（/api/admin/*）で行っている。

/**
 * ログイン状態の確認が終わるまで待つ。確認に失敗したら、未ログイン扱いにせず、やり直しを出す。
 * 確かめ直す（「もう一度確認する」「ログインし直す」）あいだはページごと読み込み中に替わり、押したボタンも h1 も消える。
 * そこで確かめ直しが終わったときに、フォーカスが body に落ちていれば、出てきたページの h1 へ移す。
 * 最初にページを開いたときと、利用者がほかの場所へ移っていたときは動かさない
 */
function WaitForAuth() {
  const { status, reload } = useAuth();
  /** 最初の確認が終わったか */
  const checkedOnce = useRef(false);
  useEffect(() => {
    if (status.state === "loading") return;
    if (!checkedOnce.current) {
      checkedOnce.current = true;
      return;
    }
    // 子のページの PageTitle は、この effect より先にマウントを終えている
    const active = document.activeElement;
    if (active === null || active === document.body) focusPageTitle();
  }, [status.state]);
  if (status.state === "loading") return <Loading />;
  if (status.state === "error") {
    return (
      <>
        {/* 見た目は下の Notice の見出しと重なるので、h1 は読み上げとタブの名前にだけ使う */}
        <PageTitle title="ログインを確認できませんでした" hidden />
        <Notice kind="error" title="ログイン状態を確認できませんでした">
          通信の状態か、サーバーに問題がある可能性があります。少し待ってから、もう一度お試しください。
        </Notice>
        <div>
          <Button variant="outline" onClick={reload}>
            もう一度確認する
          </Button>
        </div>
      </>
    );
  }
  return <Outlet />;
}

/**
 * ログインしていなければ、ログインページへ送る。いまの場所（パス・クエリ・#）を next に載せ、ログインのあとにここへ戻す。
 * ログインの期限切れの「ログインし直す」（SessionExpired）も、ログイン状態を確かめ直してここを通るので、同じく戻ってこられる。
 * 自分でログアウトしたときは next を付けない（次にログインした人が、前の人のいたページに移らないように）
 */
function RequireUser() {
  const { me, loggedOut } = useAuth();
  const location = useLocation();
  if (!me) {
    if (loggedOut) return <Navigate to="/login" replace />;
    return (
      <Navigate to={loginPagePath(location.pathname + location.search + location.hash)} replace />
    );
  }
  return <Outlet />;
}

/**
 * 運営でなければ、メンバー画面へ送る。
 * me はページを開いたときに読んだものなので、そのあとに運営にされた人は、まだ運営でないことになっている
 * （「運営になりました」のお知らせを押してここへ来る）。そこで、すぐには送らず、me を 1 回だけ読み直してから決める。
 * 読み直しても運営でないとき・読み直しに失敗したときは、メンバー画面へ送る。
 * 運営の画面のあいだを移っても、この部品は残るので、読み直すのは 1 回の訪問につき 1 回だけ
 */
function RequireAdmin() {
  const { me, refresh } = useAuth();
  const isAdmin = me?.isAdmin === true;
  /** 読み直しが終わったか */
  const [checked, setChecked] = useState(false);
  useEffect(() => {
    if (isAdmin || checked) return;
    let ignore = false;
    void refresh().then(() => {
      if (!ignore) setChecked(true);
    });
    return () => {
      ignore = true;
    };
  }, [isAdmin, checked, refresh]);
  if (isAdmin) return <Outlet />;
  if (!checked) return <Loading />;
  return <Navigate to="/" replace />;
}

export function App() {
  return (
    // 未読の件数と承認待ちの件数は、ページを移っても捨てないよう、Layout の外側で 1 つだけ持つ
    <UnreadCountProvider>
      <PendingSubmissionsProvider>
        <Routes>
          <Route element={<Layout />}>
            <Route element={<WaitForAuth />}>
              <Route path="/login" element={<LoginPage />} />
              <Route element={<RequireUser />}>
                <Route path="/" element={<MemberHomePage />} />
                <Route path="/ranking" element={<RankingPage />} />
                <Route path="/me" element={<MePage />} />
                <Route path="/users/:userId" element={<UserPage />} />
                <Route path="/tasks" element={<TasksPage />} />
                <Route path="/tasks/:taskId" element={<TaskDetailPage />} />
                <Route path="/notifications" element={<NotificationsPage />} />
                <Route path="/notifications/:id" element={<NotificationDetailPage />} />
                {/* 運営用のページは、必ずこの中に足す（中に入れたものは、すべて運営チェックを通る） */}
                <Route path="/admin" element={<RequireAdmin />}>
                  <Route index element={<AdminHomePage />} />
                  <Route path="tasks" element={<AdminTasksPage />} />
                  <Route path="tasks/new" element={<AdminTaskNewPage />} />
                  <Route path="tasks/:taskId/edit" element={<AdminTaskEditPage />} />
                  <Route path="submissions" element={<AdminSubmissionsPage />} />
                  <Route path="submissions/:progressId" element={<AdminSubmissionDetailPage />} />
                  <Route path="tasks/:taskId/participants" element={<AdminParticipantsPage />} />
                  <Route path="tasks/:taskId/quiz" element={<AdminQuizEditPage />} />
                  <Route path="members" element={<AdminMembersPage />} />
                  <Route path="notifications/new" element={<AdminNotificationFormPage />} />
                  <Route path="notifications/:id/edit" element={<AdminNotificationFormPage />} />
                  <Route path="devices" element={<AdminDevicesPage />} />
                  <Route path="encounters" element={<AdminEncountersPage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </Route>
                <Route path="*" element={<NotFoundPage />} />
              </Route>
            </Route>
          </Route>
        </Routes>
      </PendingSubmissionsProvider>
    </UnreadCountProvider>
  );
}
