import type { D1Migration } from "cloudflare:test";
import type { Bindings } from "../src/env";

// テストの中で `import { env } from "cloudflare:workers"` したときの型。
// 本番と同じバインディングに、テストの準備用の TEST_MIGRATIONS を足す。
declare global {
  namespace Cloudflare {
    interface Env extends Bindings {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
