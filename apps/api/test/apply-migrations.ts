import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// D1 はテストファイルごとに空の状態から始まるので、各ファイルの前にテーブルを作る。
// 適用済みのものは d1_migrations に記録され、同じファイル内で 2 回流れることはない。
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
