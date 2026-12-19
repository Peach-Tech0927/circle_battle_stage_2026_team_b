import { type AdminMember, adminMembersResponseSchema } from "@app/shared";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { ActionResult } from "../components/ActionResult";
import { Badge } from "../components/Badge";
import { Card } from "../components/Card";
import { LoadError, Loading } from "../components/LoadState";
import { PageTitle } from "../components/PageTitle";
import { UserLink } from "../components/UserLink";
import { displayName, formatDateTime } from "../format";
import {
  ActionButton,
  RowConfirm,
  type RowActions,
  useAdminAction,
  useLatestLoad,
} from "./adminApproval";

// 運営のメンバーの画面（/admin/members）。ログインしたことのある人の一覧と、無効化・解除。
// GitHub のアカウントがあれば誰でもログインしてメンバーになれるので、関係のない人を運営が外せるようにする。

async function fetchMembers(): Promise<AdminMember[]> {
  const res = await client.api.admin.members.$get();
  // 401 は型に出てこないので、number に広げて UnauthorizedError にできるようにする
  const status: number = res.status;
  if (!res.ok) throw responseError(status);
  return adminMembersResponseSchema.parse(await res.json()).items;
}

export function AdminMembersPage() {
  const me = useMe();
  const { state, reload } = useLatestLoad(fetchMembers);
  // 成功しても状態が変わっていても、表示はサーバーの最新に合わせる
  const { result, ...actions } = useAdminAction(reload);

  return (
    <>
      <PageTitle title="メンバー">
        ログインしたことのある人の一覧です。関係のない人がログインしていたら、無効にしてください。
        無効にした人はログインできなくなります。獲得済みのポイントは残り、ランキングなどの表示も変わりません。
      </PageTitle>

      <ActionResult result={result} />

      {state.status === "loading" && <Loading />}
      {/* 401 なら、ほかの画面と同じくログインし直す案内になる */}
      {state.status === "error" && (
        <LoadError title="一覧を読み込めませんでした" reason={state.reason} onRetry={reload} />
      )}

      {state.status === "ready" && (
        <Card title={`メンバー（${state.data.length} 人）`}>
          {state.data.length === 0 ? (
            <p className="text-ink-muted">まだ誰もログインしていません。</p>
          ) : (
            <ul className="flex w-full flex-col gap-3">
              {state.data.map((member) => (
                <MemberRow
                  key={member.id}
                  member={member}
                  self={member.id === me.id}
                  actions={actions}
                />
              ))}
            </ul>
          )}
        </Card>
      )}
    </>
  );
}

function MemberRow({
  member,
  self,
  actions,
}: {
  member: AdminMember;
  /** 自分自身か。自分は無効にできないので、ボタンの代わりに理由を出す */
  self: boolean;
  actions: RowActions;
}) {
  const label = `${displayName(member)} さん`;
  const disabled = member.disabledAt !== null;
  return (
    <li className="flex flex-col gap-3 rounded-2xl bg-sand-50 p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <UserLink user={member} />
        {member.isAdmin && <Badge>運営</Badge>}
        <Badge tone="neutral">{disabled ? "無効" : "有効"}</Badge>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="font-bold text-ink-muted">GitHub</dt>
        <dd className="break-all">{member.githubUsername}</dd>
        {member.disabledAt !== null && (
          <>
            <dt className="font-bold text-ink-muted">無効にした日時</dt>
            <dd>{formatDateTime(member.disabledAt)}</dd>
          </>
        )}
      </dl>
      {self ? (
        <p className="text-sm text-ink-muted">自分自身は無効にできません。</p>
      ) : (
        <>
          <div>
            {disabled ? (
              <ActionButton
                variant="outline"
                actions={actions}
                target={{ kind: "enable", id: member.id, label }}
              >
                有効に戻す
              </ActionButton>
            ) : (
              <ActionButton
                variant="text"
                actions={actions}
                target={{ kind: "disable", id: member.id, label }}
              >
                無効にする
              </ActionButton>
            )}
          </div>
          <RowConfirm ids={[member.id]} actions={actions} />
        </>
      )}
    </li>
  );
}
