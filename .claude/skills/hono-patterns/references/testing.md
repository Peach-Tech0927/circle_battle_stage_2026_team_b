# API のテストの書き方（apps/api/test）

SKILL.md の「11. テスト」の詳しい版。API のテストを書く・直す・足りないテストを探すときに読む。
docs/development.md の「テスト」の節にも同じ決まりが書いてある。食い違ったら docs/development.md とコードを正とする。

## 目次

1. 動く環境と決まり
2. 道具（helpers.ts・points-helpers.ts）
3. 新しいルートで最低限書くテスト
4. 同時に押されたとき（レース）のテスト
5. 時刻で結果が変わるテスト
6. 外部への fetch（Discord）のテスト
7. 実行

## 1. 動く環境と決まり

- `@cloudflare/vitest-plugin` で、Workers と同じ環境とテスト用の D1 で動く。設定は `apps/api/vitest.config.ts`。
- D1 はテストファイルごとに空から始まり、`test/apply-migrations.ts` がマイグレーションを流す。手元の開発用 DB には触らない。
- **同じファイルのテストは DB を共有する。** 前のテストのデータが残るので、一覧は件数ではなく「作ったものが含まれるか」で確かめる。ユーザーやタスクはテストごとに新しく作る（`login()` は GitHub ID を毎回変えている）。
- 書き方は `describe` と `test`（`it` ではなく `test` にそろえている）。テスト名は日本語で「〜なら 409 already_granted」のように、条件と結果を書く。
- 応答は `res.status` と `await res.json()` の両方を確かめる。書き込みの API は、DB の行も読んで確かめる（`env.DB` を drizzle に渡すか、`env.DB.prepare(...).bind(...).first()`）。

## 2. 道具

`apps/api/test/helpers.ts`:

| 名前                                                         | すること                                                                                                                             |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `login({ isAdmin, name, avatarUrl })`                        | ユーザーを 1 人作ってセッションを入れ、`{ user, cookie }` を返す                                                                     |
| `loginAsMember()` / `loginAsAdmin()`                         | メンバー / 運営としてログイン                                                                                                        |
| `request(path, init)`                                        | `app.request(path, init, env)`。ヘッダーを自由に組みたいとき                                                                         |
| `sendJson(method, path, body, cookie?, headers?)`            | JSON を送る。`Content-Type: application/json` を必ず付ける                                                                           |
| `send(method, path, cookie?)`                                | GET / DELETE                                                                                                                         |
| `insertProgress(taskId, userId, status)`                     | 進捗の行を直接入れる（完了など、API だけでは作りにくい状態から始めるとき）                                                           |
| `insertGrant(progressRow, points, { createdAt, taskTitle })` | 台帳の付与の行を直接入れる                                                                                                           |
| `insertReversal(grant, { createdAt })`                       | 取り消しの行を直接入れる                                                                                                             |
| `insertMany(table, rows)`                                    | 多くの行をまとめて直接入れる（一覧の上限を試すときなど）。D1 のバインド変数の上限（1 文 100）に収まるよう分けて、1 回の batch で流す |

`apps/api/test/points-helpers.ts`: `freezeTime(iso)`、`insertTask(title)`、ほか台帳まわりの下ごしらえ。

同じ下ごしらえを 2 つ以上のファイルで書きそうなら、helpers に足す。ファイルの中だけで使うものは、そのファイルの上に置く（`participation.test.ts` の `createTask`・`join` など）。

## 3. 新しいルートで最低限書くテスト

```ts
import { describe, expect, test } from "vitest";
import { loginAsAdmin, loginAsMember, request, send, sendJson } from "./helpers";

/** どこにもない ID。UUID の形はしているので、形ではなく「ない」ことで 404 になる */
const missingId = "00000000-0000-4000-8000-000000000000";

describe("POST /api/admin/things（作成）", () => {
  test("未ログインは 401", async () => {
    const res = await sendJson("POST", "/api/admin/things", validInput);
    expect(res.status).toBe(401);
  });

  test("メンバーは 403", async () => {
    const { cookie } = await loginAsMember();
    expect((await sendJson("POST", "/api/admin/things", validInput, cookie)).status).toBe(403);
  });

  test("運営は作成でき、201 と DB に入った行が返る", async () => {
    const { user, cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/things", validInput, cookie);
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ ...validInput, createdBy: user.id });
  });

  test("不正な入力は 400 で、どの項目が悪いかが返る", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/things", { ...validInput, title: "" }, cookie);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: string[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path[0])).toEqual(["title"]);
  });

  test("JSON として読めない本文は 400 invalid_json", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await request("/api/admin/things", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: "{",
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ ok: false, error: "invalid_json" });
  });

  test("ほかのサイトからの POST は 403 bad_origin", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/things", validInput, cookie, {
      Origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
  });
});

describe("DELETE /api/admin/things/:id", () => {
  test("ない ID は 404 not_found", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await send("DELETE", `/api/admin/things/${missingId}`, cookie);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ ok: false, error: "not_found" });
  });
});
```

JSON の本文を受け取るルートは、さらに次を書く（手本は `apps/api/test/admin-tasks.test.ts`）。

- Content-Type なし・`text/plain` の本文は 415 `unsupported_media_type` で、DB に何も入らない。「Content-Type なし」は `request` で送り、本文を `new TextEncoder().encode(...)` のバイト列にする（文字列の本文には `text/plain` が自動で付き、`sendJson` は JSON の Content-Type を必ず付けるため）。
- 64KB（`MAX_BODY_BYTES`、`src/body-limit.ts`）を超える本文は 413 `payload_too_large`。ちょうど 64KB は通ることも確かめる。
- 日時の入力（締め切りなど）は `Date.now()` からの相対で作る。タスクの作成 API はいまより前の締め切りを断るので、決まった日付はいずれ過去になってテストが落ちる。締め切りを過ぎたタスクが要るときは、作ったあとに DB で `closes_at` を書き換える（`participation.test.ts` の `createTask` の `pastClosesAt`）。

状態を持つ操作は、さらに次を書く。

- 押せない状態から押すと 409 と正しい `error`（`status` などの補足も `toEqual` で）
- 409 のとき DB が変わっていない
- 本人以外・運営自身の分など、権限の条件（403 `own_progress`）
- ほかの人向けの応答に、返してはいけない項目（`isAdmin` など）が入っていない: `expect(body.user).not.toHaveProperty("isAdmin")`

入力の境界値（50 文字は通る・51 文字は断る、など）は、スキーマのテスト（`packages/shared/src/index.test.ts`）で細かく書き、API のテストでは代表を 1 つだけ確かめる。詳しくは validation-checks スキルの `references/boundary-tests.md`。

## 4. 同時に押されたとき（レース）のテスト

条件付き書き込みが効いているかは、`Promise.all` で同時に投げて確かめる。

```ts
// apps/api/test/participation.test.ts から
test("最後の 1 枠に 2 人が同時に押しても、入れるのは 1 人だけ", async () => {
  const task = await createTask({ capacity: 1 });
  const [a, b] = [await loginAsMember(), await loginAsMember()];
  const statuses = (await Promise.all([join(task.id, a.cookie), join(task.id, b.cookie)]))
    .map((res) => res.status)
    .sort();
  expect(statuses).toEqual([201, 409]);
});
```

同時に投げても順に処理されて再現しない競合（2 人が同じ番号を数えた、など）は、ぶつかる行を先に DB に入れて状況を作る（`admin-approval.test.ts` の「同じ dedupe_key の行を先に入れておく」）。

## 5. 時刻で結果が変わるテスト

```ts
import { afterEach, vi } from "vitest";
import { freezeTime } from "./points-helpers";

afterEach(() => vi.useRealTimers());

test("日本時間の月曜 0:00 から今週になる", async () => {
  freezeTime("2026-12-13T15:00:00.000Z"); // login() より先に呼ぶ（セッションの期限が「いま」から決まるため）
  const { cookie } = await loginAsMember();
  // ...
});
```

`freezeTime` は `Date` だけを差し替え、タイマーは本物のままにする（D1 の呼び出しを止めないため）。
ロジックの関数が `now` を引数で受け取る形なら、関数のテストでは時刻を直接渡せばよい（`week.test.ts`）。

## 6. 外部への fetch（Discord）のテスト

- テスト用の bindings には Webhook の URL を入れていない。入れると、ほかのテストの承認でも送ろうとするため。
- 通知を試すときは、リクエストごとに URL を足した env と、`waitUntil` を記録する executionCtx を `app.request` に渡し、`globalThis.fetch` を `vi.spyOn` で差し替える。見本は `apps/api/test/discord-approval-notify.test.ts`。
- 本物の Discord には送らない。テスト用の URL のトークンは本物に見えない値にする。
- 確かめること: 状態が変わったときだけ送る / 409 では送らない / URL が未設定なら送らない / 送信が失敗しても API は成功のまま / ログに URL が出ない。

```ts
const testEnv = { ...env, DISCORD_MEMBER_WEBHOOK_URL: WEBHOOK };
const { ctx, settle } = fakeExecutionContext(); // waitUntil の promise を貯める
const res = await app.request(path, { method: "POST", headers: { Cookie: cookie } }, testEnv, ctx);
await settle(); // 応答のあとの処理が終わるまで待つ
```

送信の関数そのもの（文面、無害化、URL の形の確認）は、`fetch` を引数で渡して単体で試す（`discord-notify.test.ts`）。

## 7. 実行

```sh
pnpm --filter @app/api test             # API だけ
pnpm --filter @app/shared test          # 共有のスキーマ
pnpm test                               # 全部（CI と同じ）
pnpm typecheck                          # テストの型も見る（apps/api は tsconfig.test.json も）
```

1 ファイルだけ動かすときは `apps/api` で `pnpm exec vitest run test/participation.test.ts`。
