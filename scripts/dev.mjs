// 開発サーバーの起動。`pnpm dev` で実行する。
// 画面・API・ローカルの DB が 1 つのプロセスで立ち上がる。
import { checkNode, fail, isInstalled, migrateLocal, pnpm, step, webDir } from "./lib.mjs";

checkNode();
if (!isInstalled()) {
  fail("依存パッケージがまだ入っていません。先に `pnpm bootstrap` を実行してください。");
}

// 他の人が足したテーブルを取り込んだ直後でも動くように、起動のたびに確認する
step("ローカルの DB を最新にします");
migrateLocal();

step("開発サーバーを起動します（止めるときは Ctrl + C）");
pnpm(["exec", "vite", "dev", ...process.argv.slice(2)], { cwd: webDir, what: "開発サーバー" });
