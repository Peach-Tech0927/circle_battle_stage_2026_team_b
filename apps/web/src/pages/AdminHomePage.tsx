import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { PageTitle } from "../components/PageTitle";

// 運営画面のホーム。運営の人だけが開ける。
export function AdminHomePage() {
  return (
    <>
      <PageTitle title="運営画面">
        運営の人だけが開けるページです。タスクの作成など、運営用の操作はここから行います。
      </PageTitle>

      <Card title="タスク">
        <p>メンバーが取り組むタスクを作成します。</p>
        <ButtonLink to="/admin/tasks/new">タスクを作成する</ButtonLink>
      </Card>
    </>
  );
}
