import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { PageTitle } from "../components/PageTitle";
import { usePendingSubmissions } from "../pendingSubmissions";

// 運営画面のホーム。運営の人だけが開ける。
export function AdminHomePage() {
  const { count } = usePendingSubmissions();
  return (
    <>
      <PageTitle title="運営画面">
        運営の人だけが開けるページです。タスクの作成など、運営用の操作はここから行います。
      </PageTitle>

      <Card title="承認">
        {/* 読めるまで（と、読めなかったとき）は何も出さない */}
        {count !== null && (
          <p className="font-bold">
            {count > 0 ? `いま、承認待ちが ${count} 件あります。` : "いま、承認待ちはありません。"}
          </p>
        )}
        <p>
          メンバーから判定の依頼が届いた参加を確認し、承認・差し戻し・非承認を選びます。承認の取り消しもここから行います。
        </p>
        <ButtonLink to="/admin/submissions" variant="outline">
          承認待ちを見る
        </ButtonLink>
      </Card>

      <Card title="タスク">
        <p>
          タスクの一覧から、タスクごとの参加者を確かめられます。新しいタスクもここから作成します。
        </p>
        <ButtonLink to="/admin/tasks" variant="outline">
          タスクの一覧を見る
        </ButtonLink>
        <ButtonLink to="/admin/tasks/new">タスクを作成する</ButtonLink>
      </Card>

      <Card title="お知らせ">
        <p>
          全員に届くお知らせを書きます。出したお知らせは、お知らせの一覧から開いて編集・削除できます。
        </p>
        <ButtonLink to="/notifications" variant="outline">
          お知らせの一覧を見る
        </ButtonLink>
        <ButtonLink to="/admin/notifications/new" variant="outline">
          お知らせを作成する
        </ButtonLink>
      </Card>

      <Card title="メンバー">
        <p>
          ログインしたことのある人の一覧です。関係のない人がログインしていたら、ここから無効にできます。
        </p>
        <ButtonLink to="/admin/members" variant="outline">
          メンバーを見る
        </ButtonLink>
      </Card>

      <Card title="デバイス">
        <p>名札デバイスを登録し、メンバーに割り当てます。</p>
        <ButtonLink to="/admin/devices" variant="outline">
          デバイスを見る
        </ButtonLink>
      </Card>

      <Card title="出会い">
        <p>デバイスが記録した出会いの一覧です。ここから、出会いのポイントを付けます。</p>
        <ButtonLink to="/admin/encounters" variant="outline">
          出会いを見る
        </ButtonLink>
      </Card>
    </>
  );
}
