-- drizzle-kit が生成した SQL を、手で直している（Issue #75。0008_progress_released_note.sql と同じ流儀）。
-- 生成されたままの SQL は、CHECK を足すために tasks を作り直す（PRAGMA foreign_keys=OFF → __new_tasks への写し → 旧 tasks の DROP）。
-- D1 では PRAGMA foreign_keys=OFF が効かず（0007 の注意書きの 1）、旧 tasks を DROP すると、tasks を参照する notifications が
-- ON DELETE CASCADE で消え、notifications を参照する notification_reads も一緒に消える。
-- 足すのは既定値つきの NOT NULL の列 1 つなので、表を作り直さず ADD COLUMN に名前付きの列の CHECK を 2 つ付ける形にする。
-- SQLite は ADD COLUMN の CHECK を既存の行で確かめるが、既存の行の submission_method はすべて既定値の discord なので必ず通る。
-- CHECK の中身と名前は schema.ts の tasks_submission_method_values・tasks_submission_method_growth と同じ
-- （0012_snapshot.json は生成されたままで、表の CHECK として持つ）。列の CHECK でも、同じ行のほかの列（type）を参照できる。
-- 表の名前は付けない（0007 の注意書きの 3）。submissions の作成は、生成されたままにしている。
CREATE TABLE `submissions` (
	`progress_id` text PRIMARY KEY NOT NULL,
	`body` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`progress_id`) REFERENCES `progress`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "submissions_body_length" CHECK(length("submissions"."body") between 1 and 3000),
	CONSTRAINT "submissions_revision_positive" CHECK(typeof("submissions"."revision") = 'integer' and "submissions"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE `tasks` ADD COLUMN `submission_method` text DEFAULT 'discord' NOT NULL CONSTRAINT "tasks_submission_method_values" CHECK("submission_method" in ('discord', 'site', 'quiz')) CONSTRAINT "tasks_submission_method_growth" CHECK("type" = 'growth' or "submission_method" = 'discord');
