import { defineConfig } from "drizzle-kit";

// スキーマから SQL のマイグレーションを作るためだけの設定。
// 適用は wrangler（pnpm db:migrate:local）で行い、drizzle-kit の push / migrate は使わない。
export default defineConfig({
  dialect: "sqlite",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
});
