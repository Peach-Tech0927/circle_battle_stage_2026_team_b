// 最初のセットアップ。`pnpm bootstrap` で実行する。
// 何度実行しても安全なので、環境がおかしくなったらもう一度実行すればよい。
import { copyFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { checkNode, checkPnpm, migrateLocal, pnpm, step, webDir } from "./lib.mjs";

step("Node.js と pnpm のバージョンを確認します");
checkNode();
checkPnpm();

step("依存パッケージをインストールします");
pnpm(["install"], { what: "依存パッケージのインストール" });

step("ローカル用の設定ファイル（.dev.vars）を用意します");
const devVars = join(webDir, ".dev.vars");
if (existsSync(devVars)) {
  console.log("apps/web/.dev.vars はすでにあるので、そのままにします。");
} else {
  copyFileSync(join(webDir, ".dev.vars.example"), devVars);
  console.log("apps/web/.dev.vars を作りました。");
}

step("ローカルの DB にテーブルを作ります");
migrateLocal();

console.log("\n✔ セットアップが終わりました。`pnpm dev` で開発サーバーを起動できます。\n");
