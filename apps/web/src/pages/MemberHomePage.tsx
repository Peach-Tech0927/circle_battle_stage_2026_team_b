import { useCallback, useState } from "react";
import { ButtonLink } from "../components/Button";
import { PageTitle, focusPageTitle } from "../components/PageTitle";
import { WeekRankingPanel } from "../components/WeekRankingPanel";
import { EncounterCelebration } from "./EncounterCelebration";
import { TimelineSection } from "./TimelineSection";

// メンバー画面のホーム。ログインした全員（運営も含む）が使う。
// タスクの一覧への入口を置き、みんなの獲得と今週のランキングを横に並べる。自分の数字はマイページで見る。
// 出会いのポイントが届いたら、その上にお祝いのカードを出し、みんなの獲得と今週のランキングを読み直す
// （届いた行が取り消されたときも読み直す。読み直すあいだも前の内容を出したままにする）。

export function MemberHomePage() {
  // 増やすと、みんなの獲得と今週のランキングを読み直す
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => setRefreshKey((n) => n + 1), []);
  return (
    <>
      <PageTitle title="ホーム" hidden />
      {/* カードが消えて行き場をなくしたフォーカスは、ページの見出しへ移す（押したボタンが消えるときの、ほかの画面と同じ決まり） */}
      <EncounterCelebration onNewGrants={refresh} onFocusLost={focusPageTitle} />
      <div>
        <ButtonLink to="/tasks">タスクを探す</ButtonLink>
      </div>
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <TimelineSection refreshKey={refreshKey} />
        <WeekRankingPanel refreshKey={refreshKey} />
      </div>
    </>
  );
}
