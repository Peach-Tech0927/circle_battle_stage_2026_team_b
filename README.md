# PeachTech App

PeachTech のメンバーがタスクに取り組んでポイントを貯めるアプリです。
いまは雛形の段階で、画面・API・DB がつながることだけを確認できます。

## 必要なもの

| もの | バージョン | 入れ方 |
| --- | --- | --- |
| Git | 最近のもの | <https://git-scm.com/> からインストール |
| Node.js | 22.12 以上（24 を推奨） | <https://nodejs.org/ja> から LTS 版をインストール |
| pnpm | 10 以上 | `npm install -g pnpm` |

Windows は Windows 11 が対象です（Cloudflare の開発ツールの対応環境に合わせています）。ターミナルは PowerShell を使ってください。
Windows での動作はまだ確かめられていません。うまくいかない点があれば教えてください。

pnpm のバージョンは細かく気にしなくて大丈夫です。このリポジトリで使うバージョン（`package.json` の `packageManager`）に自動で切り替わります。

Docker や Cloudflare のアカウントは、ローカルで動かすだけなら要りません。

## はじめかた

```sh
git clone https://github.com/Peach-Tech0927/circle_battle_stage_2026_team_b.git
cd circle_battle_stage_2026_team_b
pnpm bootstrap
pnpm dev
```

`pnpm bootstrap` は依存のインストールとローカル DB の用意を行い、`pnpm dev` は開発サーバーを起動します。

ブラウザで <http://localhost:5173/> を開き、「接続を確認する」を押して回数が表示されれば成功です。

うまく動かなくなったら、もう一度 `pnpm bootstrap` を実行してください。何度実行しても安全です。

## コマンド

| コマンド | すること |
| --- | --- |
| `pnpm bootstrap` | 最初のセットアップ。依存のインストール、`.dev.vars` の作成、ローカル DB へのテーブル作成 |
| `pnpm dev` | 開発サーバーを起動する。画面・API・ローカルの DB が 1 つのコマンドで立ち上がる |
| `pnpm typecheck` | 全パッケージの型チェック |
| `pnpm build` | 本番用のビルド |
| `pnpm db:generate` | `apps/api/src/db/schema.ts` の変更から、マイグレーションの SQL を作る |
| `pnpm db:migrate:local` | ローカルの DB にマイグレーションを適用する（`pnpm dev` の起動時にも自動で行う） |

`pnpm setup` は pnpm 自体のコマンドなので、このリポジトリでは `pnpm bootstrap` という名前にしています。

## フォルダ構成

```
apps/web/         画面（React + Vite）。Worker の設定（wrangler.jsonc）もここ
apps/api/         API（Hono）と DB の定義（Drizzle）
packages/shared/  画面と API で共有する型・zod スキーマ・定数
firmware/         BLE デバイスのファームウェア（中身はこれから）
scripts/          セットアップ用のスクリプト
```

画面と API は別のフォルダですが、動かすときは 1 つの Cloudflare Worker になります。
`/api/` で始まる URL は API が処理し、それ以外は画面を返します。

## DB の中身を見る

`pnpm dev` を動かしたまま、<http://localhost:5173/cdn-cgi/local/explorer> を開くと、ローカルの DB を表で見たり編集したりできます。

ローカルの DB は `apps/web/.wrangler/` にファイルとして保存されます。最初からやり直したいときは、このフォルダを消して `pnpm bootstrap` を実行してください。

## テーブルを変えるとき

1. `apps/api/src/db/schema.ts` を編集する
2. `pnpm db:generate` を実行する（`apps/api/drizzle/` に SQL と `meta/` の更新ができる）
3. `pnpm db:migrate:local` を実行して、ローカルの DB に反映する（`pnpm dev` を起動し直しても反映される）
4. 画面や API で動きを確かめる
5. `schema.ts` の変更と、`apps/api/drizzle/` 以下の変更（SQL と `meta/` の両方）をまとめてコミットする

`meta/` は次のマイグレーションを作るときの基準になります。SQL だけをコミットすると、他の人の環境で番号や内容がずれます。

マイグレーションのファイルは 2 人が同時に作ると衝突しやすいので、DB の変更は API 担当に集めます。

## 秘密情報の扱い

このリポジトリは公開されています。次のものは絶対にコミットしないでください。

- `apps/web/.dev.vars`（GitHub ログイン用の Client Secret など）
- デバイスの API キー

値は `.dev.vars` にだけ書きます。`.dev.vars` は `.gitignore` で除外してあり、リポジトリには値の入っていない `.dev.vars.example` だけを置いています。

`pnpm build` でできる `apps/web/dist/` にも `.dev.vars` の中身がコピーされます。`dist` フォルダをそのまま人に渡したり、どこかにアップロードしたりしないでください（Git からは除外してあります）。

## 本番に出すとき

本番へのデプロイはまだ準備していません。出す前に、少なくとも次が必要です。

- Cloudflare に本番用の D1 を作り、`apps/web/wrangler.jsonc` の `database_id` をその ID に置き換える
- 本番の D1 にマイグレーションを適用する（ローカル用の `pnpm db:migrate:local` では本番には反映されない）
- 確認用の `POST /api/health` と `health_checks` テーブルを消す（誰でも DB に書き込めるため）
- GitHub ログインを入れたあとは、本番用の秘密情報を Cloudflare に登録する

## 名前を変えるとき

名前が書いてある場所は次のとおりです。

| 変えたいもの | 場所 | 影響 |
| --- | --- | --- |
| 画面に出るアプリ名 | `packages/shared/src/index.ts` の `APP_NAME`、`apps/web/index.html` の `<title>` | なし |
| Worker の名前 | `apps/web/wrangler.jsonc` の `name` | `*.workers.dev` の URL が変わる |
| DB の名前 | `apps/web/wrangler.jsonc` の `database_name` | Cloudflare 側の DB と合わせる必要がある |
| ルートのパッケージ名 | `package.json` の `name` | なし |

パッケージ名（`@app/web` など）とコード内の `env.DB` には、アプリ名を入れていません。

## 困ったとき

**「Node.js のバージョンが古いです」と出る**
Node.js を 22.12 以上にしてください。`node -v` では新しいのにこのエラーが出る場合は、pnpm が別の古い Node で動いています。Volta で pnpm を入れていると、pnpm は入れたときの Node で動き続けます。Node を新しくしたあとに `volta install pnpm` で入れ直すと直るはずです（この手順はまだ確かめられていません）。

**Windows で「このシステムではスクリプトの実行が無効になっている」と出る**
PowerShell の設定で pnpm の起動が止められている可能性があります（まだ Windows で確かめられていないので、出たら教えてください）。

**「Port 5173 is already in use」と出る**
別のターミナルで `pnpm dev` が動いたままです。そちらを Ctrl + C で止めてください。GitHub ログインのコールバック URL と合わせるため、ポートは 5173 に固定しています。
