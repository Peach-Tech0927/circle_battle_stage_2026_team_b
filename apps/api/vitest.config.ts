import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// API のテストは Workers と同じ実行環境で動かす。
// wrangler.jsonc は apps/web にあり、main も画面用の入口を指しているので読み込まず、
// テストに要る設定（D1 と互換性の設定）だけをここで直接渡す。
export default defineConfig(async () => {
  // pnpm のスクリプトは apps/api をカレントディレクトリにして動くので、ここからの相対パスで読める
  const migrations = await readD1Migrations("./drizzle");

  return {
    plugins: [
      cloudflareTest({
        miniflare: {
          // apps/web/wrangler.jsonc と同じ値にする。あちらを変えたら、ここも合わせる
          compatibilityDate: "2026-12-01",
          compatibilityFlags: ["nodejs_compat"],
          d1Databases: ["DB"],
          // テストの準備でマイグレーションを流すためだけのバインディング（test/apply-migrations.ts で使う）
          bindings: { TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: {
      include: ["test/**/*.test.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
