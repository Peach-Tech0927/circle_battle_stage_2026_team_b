-- drizzle-kit が生成した SQL を、手で直している（Issue #65）。
-- 生成されたままの SQL は、CHECK を足すために progress を作り直す（PRAGMA foreign_keys=OFF → __new_progress への写し）。
-- D1 では PRAGMA foreign_keys=OFF が効かず、progress を参照する point_entries の外部キーで失敗する（0007 の注意書きの 1・2）。
-- 足すのは null を許す列 1 つなので、表を作り直さず ADD COLUMN に列の CHECK を付ける形にする。
-- SQLite は ADD COLUMN の CHECK を既存の行で確かめるが、既存の行の released_note はすべて NULL なので必ず通る。
-- CHECK の中身と名前は schema.ts の progress_released_note と同じ（0008_snapshot.json は生成されたままで、表の CHECK として持つ）。
-- 列の CHECK でも、ほかの列（status・released_reason）を参照できる。表の名前は付けない（0007 の注意書きの 3）。
ALTER TABLE `progress` ADD COLUMN `released_note` text CONSTRAINT "progress_released_note" CHECK("released_note" is null or ("status" = 'released' and "released_reason" = 'admin' and length("released_note") between 1 and 200));--> statement-breakpoint
CREATE INDEX `progress_user_admin_released_idx` ON `progress` (`user_id`,`updated_at`) WHERE "progress"."status" = 'released' and "progress"."released_reason" = 'admin';
