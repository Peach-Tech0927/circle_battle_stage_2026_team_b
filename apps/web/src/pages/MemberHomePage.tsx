import { type HealthResponse, healthResponseSchema } from "@app/shared";
import { useState } from "react";
import { client } from "../api";
import { useMe } from "../auth";
import { Button, ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";
import { TimelineSection } from "./TimelineSection";

type Health =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; data: HealthResponse }
  | { status: "error"; message: string };

// メンバー画面のホーム。ログインした全員（運営も含む）が使う。みんなの獲得（タイムライン）を出す。
export function MemberHomePage() {
  const me = useMe();
  const [health, setHealth] = useState<Health>({ status: "idle" });

  async function checkHealth() {
    // 確認中にもう一度押されても、重ねて実行しない
    if (health.status === "loading") return;
    setHealth({ status: "loading" });
    try {
      const res = await client.api.health.$post();
      if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
      setHealth({ status: "ok", data: healthResponseSchema.parse(await res.json()) });
    } catch (e) {
      setHealth({ status: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <>
      <PageTitle title="ホーム">ようこそ、{me.name ?? me.githubUsername} さん。</PageTitle>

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

      {/* 雛形の確認用。本物の機能ができたら消してよい */}
      <Card title="DB との接続（確認用）">
        <p>ボタンを押すと、API 経由で DB に 1 行書き込み、件数を読み出します。</p>
        <Button variant="outline" onClick={checkHealth}>
          接続を確認する
        </Button>
        {health.status === "loading" && <p role="status">確認中…</p>}
        {health.status === "ok" && (
          <Notice kind="success" title="つながっています">
            これまでの確認回数: {health.data.count} 回（{health.data.checkedAt}）
          </Notice>
        )}
        {health.status === "error" && (
          <Notice kind="error" title="接続できませんでした">
            {health.message}
          </Notice>
        )}
      </Card>
    </>
  );
}
