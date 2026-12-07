import { APP_NAME, type HealthResponse, healthResponseSchema } from "@app/shared";
import { useState } from "react";
import { client } from "./api";

type State =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ok"; data: HealthResponse }
  | { status: "error"; message: string };

// 雛形の確認用の画面。画面 → API → DB がつながっているかを確かめるだけ。
export function App() {
  const [state, setState] = useState<State>({ status: "idle" });

  async function check() {
    setState({ status: "loading" });
    try {
      const res = await client.api.health.$post();
      if (!res.ok) throw new Error(`API が ${res.status} を返しました`);
      const data = healthResponseSchema.parse(await res.json());
      setState({ status: "ok", data });
    } catch (e) {
      setState({ status: "error", message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <main>
      <h1>{APP_NAME}</h1>
      <p>雛形の確認用ページです。ボタンを押すと、API 経由で DB に 1 行書き込み、件数を読み出します。</p>
      <button type="button" onClick={check} disabled={state.status === "loading"}>
        接続を確認する
      </button>
      {state.status === "loading" && <p>確認中…</p>}
      {state.status === "ok" && (
        <p>
          つながっています。これまでの確認回数: {state.data.count} 回（{state.data.checkedAt}）
        </p>
      )}
      {state.status === "error" && <p role="alert">失敗しました: {state.message}</p>}
    </main>
  );
}
