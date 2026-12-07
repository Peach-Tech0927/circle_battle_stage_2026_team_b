// ローカルの DB にマイグレーションを適用する。`pnpm db:migrate:local` で実行する。
import { checkNode, migrateLocal } from "./lib.mjs";

checkNode();
migrateLocal();
