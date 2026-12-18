import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// 画面のテスト用の設定。vite.config.ts は読み込まない。
// あちらの cloudflare() プラグインは Worker を立ち上げようとし、テストには要らないため。
// 見た目のクラスはテストでは確かめないので、Tailwind のプラグインも入れていない。
export default defineConfig({
  plugins: [react()],
  test: {
    // ブラウザの代わりに jsdom で画面を組み立てる
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["./test/setup.ts"],
  },
});
