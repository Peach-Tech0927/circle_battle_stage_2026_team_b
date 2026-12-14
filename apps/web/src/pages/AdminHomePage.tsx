import { useState } from "react";
import { client } from "../api";
import { Button, ButtonLink } from "../components/Button";
import { Card } from "../components/Card";
import { Notice } from "../components/Notice";
import { PageTitle } from "../components/PageTitle";

type Ping = { status: "idle" } | { status: "loading" } | { status: "ok" } | { status: "error"; message: string };

// 運営画面のホーム。運営の人だけが開ける。中身はこれから作る。
export function AdminHomePage() {
  const [ping, setPing] = useState<Ping>({ status: "idle" });

  async function checkAdminApi() {
    // 確認中にもう一度押されても、重ねて実行しない
    if (ping.status === "loading") return;
    setPing({ status: "loading" });
    try {
      const res = await client.api.admin.ping.$get();
      if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
      setPing({ status: "ok" });
    } catch (e) {
      setPing({ status: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <>
      <PageTitle title="運営画面">運営の人だけが開けるページです。タスクの作成や承認は、ここに作っていきます。</PageTitle>

      <Card title="タスク">
        <p>メンバーが取り組むタスクを作成します。</p>
        <ButtonLink to="/admin/tasks/new">タスクを作成する</ButtonLink>
      </Card>

      {/* 雛形の確認用。本物の機能ができたら消してよい */}
      <Card title="運営用 API（確認用）">
        <p>ボタンを押すと、運営だけが呼べる API を呼びます。</p>
        <Button variant="outline" onClick={checkAdminApi}>
          運営用の API を呼ぶ
        </Button>
        {ping.status === "loading" && <p role="status">確認中…</p>}
        {ping.status === "ok" && <Notice kind="success" title="運営用の API を呼べました" />}
        {ping.status === "error" && (
          <Notice kind="error" title="運営用の API を呼べませんでした">
            {ping.message}
          </Notice>
        )}
      </Card>
    </>
  );
}
