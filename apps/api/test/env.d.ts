import type { D1Migration } from "cloudflare:test";
import type { Bindings } from "../src/env";

// テストの中で `import { env } from "cloudflare:workers"` したときの型。
// 本番と同じバインディングに、テストの準備用の TEST_MIGRATIONS と、マイグレーションのテスト用の MIGRATION_DB を足す。
declare global {
  namespace Cloudflare {
    interface Env extends Bindings {
      TEST_MIGRATIONS: D1Migration[];
      /** マイグレーションを自動では流さない D1。test/migration-0004.test.ts だけで使う */
      MIGRATION_DB: D1Database;
    }
  }
}
