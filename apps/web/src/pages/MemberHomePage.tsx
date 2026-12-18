import { useMe } from "../auth";
import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { PageTitle } from "../components/PageTitle";
import { displayName } from "../format";
import { TimelineSection } from "./TimelineSection";

// メンバー画面のホーム。ログインした全員（運営も含む）が使う。みんなの獲得（タイムライン）を出す。
export function MemberHomePage() {
  const me = useMe();

  return (
    <>
      <PageTitle title="ホーム">ようこそ、{displayName(me)} さん。</PageTitle>

      {/* 運営の人にだけ出す。本当の権限チェックは API 側で行っている */}
      {me.isAdmin && (
        <div>
          <ButtonLink to="/admin/tasks/new">タスク作成</ButtonLink>
        </div>
      )}

      <Card title="タスク">
        <p>タスクに取り組んで、ポイントを貯めましょう。</p>
        <ButtonLink to="/tasks" variant="outline">
          タスクを見る
        </ButtonLink>
      </Card>

      <Card title="アカウント">
        {/* 狭い画面では縦に並べる。長い名前は枠の中で折り返す */}
        <dl className="grid w-full grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-[auto_minmax(0,1fr)]">
          <dt className="text-std-16B-170">GitHub のユーザー名</dt>
          <dd className="min-w-0 break-all">@{me.githubUsername}</dd>
          <dt className="text-std-16B-170">権限</dt>
          <dd>{me.isAdmin ? "運営" : "メンバー"}</dd>
        </dl>
      </Card>

      <TimelineSection />
    </>
  );
}
