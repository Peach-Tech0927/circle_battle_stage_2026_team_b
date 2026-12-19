import {
  type PublicHistoryItem,
  type UserHistoryResponse,
  type UserProfileResponse,
  userHistoryResponseSchema,
  userProfileResponseSchema,
} from "@app/shared";
import { useCallback } from "react";
import { useLocation, useParams } from "react-router";
import { client, responseError } from "../api";
import { useMe } from "../auth";
import { Avatar } from "../components/Avatar";
import { ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { LoadError, LoadMore, Loading } from "../components/LoadState";
import { Notice } from "../components/Notice";
import { EntryTaskTitle } from "../components/EntryTaskTitle";
import { PageTitle } from "../components/PageTitle";
import { PointStanding } from "../components/PointStanding";
import { Points } from "../components/Points";
import { TextLink } from "../components/TextLink";
import { displayName, formatDateTime } from "../format";
import { isId } from "../ids";
import { type Page, usePagedList } from "../usePagedList";
import { useLoad } from "../useLoad";

// ほかのユーザーのページ（/users/:userId）。API がほかの人向けに返す項目（名前・アイコン・ポイント・順位・有効な獲得履歴）だけを出す。

type Profile = { found: true; data: UserProfileResponse } | { found: false };

export function UserPage() {
  const { userId = "" } = useParams();
  // ID の形でなければ、そのユーザーはいない。API のパスを差し替えられないよう、呼ばずに「見つかりません」を出す
  if (!isId(userId)) return <UserNotFound />;
  // 別のユーザーのページへ移ったら、読み込みも「もっと見る」の状態も最初からやり直す
  return (
    <>
      <BackToAdmin />
      <UserPageContent key={userId} userId={userId} />
    </>
  );
}

/** 運営の画面で名前を押して来たときだけ、元の画面へ戻るリンクを出す（このページはメンバー画面なので、ナビでは戻れない） */
function BackToAdmin() {
  const me = useMe();
  const state: unknown = useLocation().state;
  const from =
    state && typeof state === "object" && "adminFrom" in state ? state.adminFrom : undefined;
  if (!me.isAdmin || typeof from !== "string" || !from.startsWith("/admin/")) return null;
  return (
    <div>
      <ButtonLink to={from} variant="text" size="sm" className="-ml-3">
        <span aria-hidden="true">←</span>
        運営の画面へ戻る
      </ButtonLink>
    </div>
  );
}

function UserNotFound() {
  return (
    <>
      <PageTitle title="ユーザーが見つかりません">
        URL が間違っているか、このユーザーはいなくなった可能性があります。
      </PageTitle>
      <div>
        <ButtonLink to="/ranking" variant="outline">
          ランキングへ戻る
        </ButtonLink>
      </div>
    </>
  );
}

function UserPageContent({ userId }: { userId: string }) {
  const me = useMe();
  const loadProfile = useCallback(async (): Promise<Profile> => {
    const res = await client.api.users[":userId"].$get({ param: { userId } });
    if (res.ok) return { found: true, data: userProfileResponseSchema.parse(await res.json()) };
    // 型の上の失敗は 404 だけだが、ほかの失敗（500 など）も起こりうるので number として比べる
    const status: number = res.status;
    if (status === 404) return { found: false };
    throw responseError(status);
  }, [userId]);
  const profile = useLoad(loadProfile);

  if (profile.state.status === "loading") {
    return (
      <>
        <PageTitle title="ユーザーのページ" />
        <Loading />
      </>
    );
  }
  if (profile.state.status === "error") {
    return (
      <>
        <PageTitle title="ユーザーのページ" />
        <LoadError
          title="ユーザーの情報を読み込めませんでした"
          reason={profile.state.reason}
          onRetry={profile.retry}
        />
      </>
    );
  }
  if (!profile.state.data.found) return <UserNotFound />;

  const { data } = profile.state.data;
  const name = displayName(data.user);
  return (
    <>
      <PageTitle title={`${name} さんのページ`} />
      {/* 自分の ID のときも、ほかの人から見える形で出す。取り消しや取り組み中のタスクはマイページにある */}
      {data.user.id === me.id && (
        <Notice kind="info" title="あなたのページです">
          ほかの人からは、このように見えます。取り組み中のタスクや取り消しの記録は、
          <TextLink to="/me">マイページ</TextLink>で確かめられます。
        </Notice>
      )}

      <Card title="プロフィール">
        <div className="flex min-w-0 items-center gap-4">
          <Avatar url={data.user.avatarUrl} name={name} size="lg" />
          <div className="min-w-0">
            <p className="text-xl font-black break-all">{name}</p>
            <p className="text-sm break-all text-ink-muted">
              <span className="sr-only">GitHub のユーザー名 </span>@{data.user.githubUsername}
            </p>
          </div>
        </div>
        <PointStanding {...data} />
      </Card>

      <Card title="獲得履歴">
        <UserHistoryList userId={data.user.id} first={data.history} />
      </Card>
    </>
  );
}

function UserHistoryList({ userId, first }: { userId: string; first: Page<PublicHistoryItem> }) {
  const fetchHistory = useCallback(
    async (cursor: string): Promise<UserHistoryResponse> => {
      const res = await client.api.users[":userId"].history.$get({
        param: { userId },
        query: { cursor },
      });
      if (!res.ok) throw responseError(res.status);
      return userHistoryResponseSchema.parse(await res.json());
    },
    [userId],
  );
  const list = usePagedList(first, fetchHistory);
  if (list.items.length === 0) {
    return <p className="text-ink-muted">まだ、ポイントを獲得していません。</p>;
  }
  return (
    <>
      <ol aria-label="獲得履歴" className="flex w-full flex-col divide-y divide-sand-200">
        {list.items.map((item) => (
          <li
            key={item.id}
            className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0"
          >
            <div className="flex min-w-0 flex-col gap-1">
              {/* 出会いの taskTitle は「△△ さんと会った」（付与した時点の相手の名前）なので、そのまま出す */}
              <p className="break-all">
                {item.reason === "encounter" ? (
                  item.taskTitle
                ) : (
                  <>
                    <EntryTaskTitle item={item} />
                    をクリア
                  </>
                )}
              </p>
              <p className="text-xs text-ink-muted">
                <time dateTime={item.createdAt}>{formatDateTime(item.createdAt)}</time>
              </p>
            </div>
            <p className="shrink-0 font-num text-lg font-semibold">
              <Points value={item.points} signed />
            </p>
          </li>
        ))}
      </ol>
      <LoadMore
        hasMore={list.hasMore}
        loading={list.loadingMore}
        error={list.error}
        onLoadMore={list.loadMore}
      />
    </>
  );
}
