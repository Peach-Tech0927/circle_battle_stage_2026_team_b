# security-checks の確認項目と確かめ方

SKILL.md の観点を、手を動かして確かめるための一覧。触った境界の節だけを使う。コマンドはリポジトリのルートで実行する。

## 目次

1. 差分から境界を拾う grep
2. 認証と認可
3. 情報を返しすぎない
4. CSRF
5. OAuth・セッション
6. 同時操作
7. 表示（XSS・文言）
8. 外部 fetch・Discord
9. 秘密情報
10. ヘッダー・量・依存
11. API のテストで確かめる書き方
12. 手元の開発サーバーで確かめる

## 1. 差分から境界を拾う grep

```sh
# 追加・変更されたルート
git diff origin/main... -- apps/api/src | grep -nE '^\+.*\.(get|post|patch|put|delete|all|route|use)\('
# Cookie・リダイレクト・外部通信
git diff origin/main... | grep -nE '^\+.*(setCookie|deleteCookie|redirect\(|fetch\(|waitUntil)'
# 画面で危ない書き方
git diff origin/main... -- apps/web | grep -nE '^\+.*(dangerouslySetInnerHTML|href=\{|src=\{|window\.location|\.message)'
# 秘密らしい値
git diff origin/main... | grep -nE '^\+.*(ghp_|gho_|discord(app)?\.com/api/webhooks/[0-9]+/|CLIENT_SECRET=.+)'
```

## 2. 認証と認可

- [ ] 新しいルーターの先頭に `.use(requireUser)` がある。または `adminRoutes`（`apps/api/src/index.ts`）の下に `.route` で足している。
- [ ] `api` に直接足したルートがない。ある場合、未ログインで呼べてよい理由がある。
- [ ] `.use("/admin/*", requireAdmin)` が、ルートの登録より上にある。
- [ ] パスや本文の ID で資源を引く処理で、所有者（`user_id = c.var.user.id`）か権限を SQL の条件に入れている。
- [ ] 操作者を記録する列（`created_by` など）は `c.var.user` から入れ、本文から受け取っていない。
- [ ] 運営が自分の分を承認・非承認・取り消しできない条件が SQL にある（`ne(progress.userId, adminId)`）。
- [ ] 画面のガード（`RequireAdmin`）を足しただけで、API の判定がない、ということがない。
- [ ] 確かめるテストがある: 未ログイン 401、メンバー 403（運営用）、他人の資源 404 か 403。

## 3. 情報を返しすぎない

- [ ] 他人についての項目が、#28 の 6 節の一覧（ID・表示名・GitHub のユーザー名・アイコン・ポイント・順位・有効な獲得履歴）に収まる。
- [ ] 応答を shared の応答スキーマで `parse` している。そのスキーマの `extend` の元に、運営の ID・`isAdmin`・承認者が入っていない（メンバー向けのタスクは `taskBaseSchema` から。`createdBy` を持つ `taskSchema` から extend していない）。SELECT の列も同じ（`member-tasks.ts` の `memberTaskColumns`）。
- [ ] 他人のユーザー情報に `publicUserSchema` を使っている。`toPublicUser` を他人に使っていない。
- [ ] 取り消しの記録や取り組み中のタスクを、本人以外に返していない（`selectPublicHistory` と `selectMyHistory` の使い分け）。
- [ ] 確かめ方: メンバーの Cookie で API を呼び、JSON のキーを一覧にして見る。

  ```sh
  curl -s http://localhost:5173/api/users/<userId> -H 'Cookie: session=<トークン>' \
    | node -e 'const keys=new Set();const walk=(v,p)=>{if(v&&typeof v==="object")for(const [k,c] of Object.entries(v)){const q=Array.isArray(v)?p+"[]":p+"."+k;keys.add(q);walk(c,q)}};let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{walk(JSON.parse(s),"");console.log([...keys].join("\n"))})'
  ```

## 4. CSRF

- [ ] 状態を変える処理が GET にない。
- [ ] セッション Cookie の `sameSite` が `Lax` のまま。
- [ ] `sameOriginOnly` を外す・迂回する変更（CORS の許可、別の Hono アプリへのマウント）がない。
- [ ] テスト: `Origin: https://evil.example` を付けた書き込みが 403 `bad_origin`（`apps/api/test/admin-tasks.test.ts` に手本がある）。

## 5. OAuth・セッション

- [ ] コールバックで `state` の不一致・欠落を `invalid_state` で断る分岐が残っている。
- [ ] `oauth_tx` を成否にかかわらず消している。
- [ ] 戻り先を足すなら: `/` 始まり、`//` と `/\` 始まりを拒否、`oauth_tx` に保存。`https://evil.example`、`//evil.example`、`/\evil.example`、`javascript:alert(1)` で試す。
- [ ] GitHub のトークンを保存・ログ出力していない。scope が `read:user` のまま。
- [ ] セッションの Cookie は `setSessionCookie` / `clearSessionCookie` を通している（名前は https で `__Host-session`、http で `session`。属性は `httpOnly`、`secure: isSecure(c)`、`sameSite: "Lax"`、`path: "/"`、`Domain` なし）。ほかの Cookie も `httpOnly`・`secure: isSecure(c)`・`sameSite: "Lax"`・`path` を付ける。
- [ ] 1 つの応答に、セッションの Cookie の `Set-Cookie` が 2 つ載らない（ログアウト・ログインの応答で、延長の Cookie が付かない）。
- [ ] ログアウトで `sessions` の行が消える（Local Explorer で確かめられる）。
- [ ] ユーザーを止める処理を足したなら: ログインで弾く、`loadUser` で弾く、既存の `sessions` を消す、の 3 つ。

## 6. 同時操作

- [ ] 状態を変える文が `WHERE status IN (...)` などの条件付きで、0 行なら 409。
- [ ] SELECT してから UPDATE する 2 段の処理になっていない。
- [ ] 台帳と進捗を両方変えるなら、1 回の `batch()` で「台帳に条件付きで足す → 足せたときだけ進捗を変える」の順。
- [ ] 二重を最後に止める一意制約がある。UNIQUE 違反を `isUniqueError` で 409 にしている。
- [ ] 通知は「変わったとき」だけ送る。
- [ ] 確かめ方: 同じリクエストを `Promise.all` で 2 本同時に送り、片方が 409・台帳が 1 行であること（`apps/api/test/admin-approval.test.ts` に同時承認のテストがある）。

## 7. 表示（XSS・文言）

- [ ] `dangerouslySetInnerHTML` を使っていない。
- [ ] `href` / `src` に入れる外部の値は、`new URL(v).protocol` が `https:` などの許可した値のときだけ使う。
- [ ] クエリの値・API のエラー文字列・`e.message` を、そのまま利用者向けの文言にしていない（`LoginPage.tsx` の `LOGIN_ERRORS` のような固定の一覧から選ぶ）。
- [ ] 試す値: `<img src=x onerror=alert(1)>`、`javascript:alert(1)`、`"><script>`、RLO（`\u202e`）入りの名前。表示が崩れず、スクリプトが動かないこと。ブラウザで試すときは、alert が出るとツールが止まるので、`onerror=console.log(1)` のように console に出る値で試す。

## 8. 外部 fetch・Discord

- [ ] 宛先が固定のホストか、`isDiscordWebhookUrl` のような厳しい形の確認を通している。
- [ ] `redirect: "manual"` で 3xx を失敗にしている。
- [ ] `AbortSignal.timeout` がある。
- [ ] 応答後の処理は `runAfterResponse` で包み、例外が外に出ない。
- [ ] 文面に入れる利用者の文字列は `sanitizeForDiscord` を通し、`allowed_mentions: { parse: [] }` がある（`postToDiscord` を経由していれば満たす）。
- [ ] Webhook の URL をログ・例外・応答に出していない。失敗のログは状態コードか `error.name` だけ。
- [ ] テストでは本物の Discord に送らず、`globalThis.fetch` を `vi.spyOn` で差し替える（`apps/api/test/discord-approval-notify.test.ts`）。

## 9. 秘密情報

- [ ] 新しい秘密は `Bindings`（`apps/api/src/env.ts`）と `apps/web/.dev.vars.example`（値は空）に名前だけ足した。
- [ ] `wrangler.jsonc` の `vars` に秘密を書いていない。本番は `pnpm exec wrangler secret put <名前>`（`apps/web` で）。
- [ ] `.dev.vars` を `cat` して会話やログに出していない。Discord の Webhook が設定されているかだけを見るなら、`exploratory-testing` スキルの `scripts/check-discord.mjs` を使う（値を出さず、`KEY = 値` や `export` の書き方、環境別のファイルも数え、迷ったら「設定あり」とする）。自前の `grep '^KEY=.'` は書き方の違いを見落とすので、「設定なし」の根拠にしない。

## 10. ヘッダー・量・依存

- [ ] ヘッダーは `apps/web/public/_headers`（画面）と `apps/api/src/index.ts` の `apiSecureHeaders`（`/api`）の両方に残っている。`.use("/api/*", apiSecureHeaders)` が `.route("/api", api)` より前にある。
- [ ] 外から読み込む先（フォント・画像・スクリプト）を増やした変更で、`_headers` の CSP にも足している。足りないものはブラウザの console の CSP 違反で確かめる。`packages/shared` の `z.config({ jitless: true })` が残っている（消すと zod が eval を試して CSP 違反が出る）。
- [ ] 確かめ方: `_headers` は `pnpm dev` では効かない。`pnpm build` のあと `pnpm --filter @app/web preview` で開き、`curl -sI http://localhost:<port>/` と `curl -sI http://localhost:<port>/api/auth/me` でヘッダーを見る。
- [ ] 書き込みの API を繰り返し呼んで行が無制限に増えないか。増えるなら報告し、対策の仕組みを入れる前に相談する。
- [ ] 本文を読むルートに `jsonBodyLimit`（`apps/api/src/body-limit.ts`）が validator より前に付いている。一覧の件数に上限がある。
- [ ] `pnpm audit --prod` の結果。開発用だけの指摘は情報として扱う。

## 11. API のテストで確かめる書き方

`apps/api/test/helpers.ts` の道具を使う。Origin を付けないリクエストは `sameOriginOnly` を通る。

```ts
import { describe, expect, test } from "vitest";
import { loginAsAdmin, loginAsMember, send, sendJson } from "./helpers";

describe("POST /api/admin/xxx の権限", () => {
  test("未ログインは 401", async () => {
    const res = await sendJson("POST", "/api/admin/xxx", {});
    expect(res.status).toBe(401);
  });

  test("メンバーは 403", async () => {
    const { cookie } = await loginAsMember();
    const res = await sendJson("POST", "/api/admin/xxx", {}, cookie);
    expect(res.status).toBe(403);
  });

  test("ほかのサイトからは 403", async () => {
    const { cookie } = await loginAsAdmin();
    const res = await sendJson("POST", "/api/admin/xxx", {}, cookie, {
      Origin: "https://evil.example",
    });
    expect(res.status).toBe(403);
  });
});

test("ほかの人のページに運営かどうかが出ない", async () => {
  const admin = await loginAsAdmin();
  const member = await loginAsMember();
  const res = await send("GET", `/api/users/${admin.user.id}`, member.cookie);
  expect(JSON.stringify(await res.json())).not.toMatch(/isAdmin|is_admin/);
});
```

実行は `pnpm --filter @app/api test`。

## 12. 手元の開発サーバーで確かめる

`pnpm dev`（http://localhost:5173）を起動しておく。ログイン済みの Cookie の作り方は `exploratory-testing` スキルの `references/local-data.md` にある（`users` と `sessions` に行を入れ、`session=<トークン>` を送る）。

```sh
# 未ログイン
curl -s -i http://localhost:5173/api/tasks
# Origin が違う書き込み
curl -s -i -X POST http://localhost:5173/api/tasks/<taskId>/participation \
  -H "Cookie: session=<トークン>" -H "Origin: https://evil.example"
```

`hc` の `param` の扱いの漏れ（決まりは `hono-patterns` の「hc の `param` に渡す値」）は curl では再現しない（ブラウザの `useParams` がデコードした値を `hc` がそのまま埋め込み、`fetch` が `..` を畳むところで起きる）。ブラウザで `http://localhost:5173/users/..%2Ftasks` や `http://localhost:5173/tasks/..%2Fme%2Fsummary` を開き、ネットワークのリクエスト（`read_network_requests`）で実際に呼ばれた API のパスを見る。`isId` が効いていれば、API は呼ばれずに「見つかりません」が出る。

`--remote` は付けない。本番の DB に触る。
