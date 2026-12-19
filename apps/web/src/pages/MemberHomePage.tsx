import { PageTitle } from "../components/PageTitle";
import { WeekRankingPanel } from "../components/WeekRankingPanel";
import { TimelineSection } from "./TimelineSection";

// メンバー画面のホーム。ログインした全員（運営も含む）が使う。
// みんなの獲得と今週のランキングを横に並べる。自分の数字はマイページで見る。

export function MemberHomePage() {
  return (
    <>
      <PageTitle title="ホーム" hidden />
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        <TimelineSection />
        <WeekRankingPanel />
      </div>
    </>
  );
}
