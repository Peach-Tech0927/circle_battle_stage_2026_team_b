-- drizzle-kit が生成した SQL を、手で直している（Issue #75。0008_progress_released_note.sql と同じ流儀）。
-- 生成されたままの SQL は、CHECK を足すために tasks を作り直す（PRAGMA foreign_keys=OFF → __new_tasks への写し → 旧 tasks の DROP）。
-- D1 では PRAGMA foreign_keys=OFF が効かず（0007 の注意書きの 1）、旧 tasks を DROP すると、tasks を参照する notifications が
-- ON DELETE CASCADE で消え、notifications を参照する notification_reads も一緒に消える。
-- 足すのは既定値つきの NOT NULL の列 1 つなので、表を作り直さず ADD COLUMN に名前付きの列の CHECK を 2 つ付ける形にする。
-- SQLite は ADD COLUMN の CHECK を既存の行で確かめるが、既存の行の submission_method はすべて既定値の discord なので必ず通る。
-- CHECK の中身と名前は schema.ts の tasks_submission_method_values・tasks_submission_method_growth と同じ
-- （0014_snapshot.json は生成されたままで、表の CHECK として持つ）。列の CHECK でも、同じ行のほかの列（type）を参照できる。
-- 表の名前は付けない（0007 の注意書きの 3）。submissions・submission_images・quizzes・quiz_attempts の作成は、生成されたままにしている
-- （開発中は 3 つのマイグレーションに分かれていたものを、main の 0012・0013 のあとに 1 つにまとめた）。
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
ALTER TABLE `tasks` ADD COLUMN `submission_method` text DEFAULT 'discord' NOT NULL CONSTRAINT "tasks_submission_method_values" CHECK("submission_method" in ('discord', 'site', 'quiz')) CONSTRAINT "tasks_submission_method_growth" CHECK("type" = 'growth' or "submission_method" = 'discord');--> statement-breakpoint
CREATE TABLE `submission_images` (
	`id` text PRIMARY KEY NOT NULL,
	`progress_id` text NOT NULL,
	`position` integer NOT NULL,
	`content_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`progress_id`) REFERENCES `progress`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "submission_images_position_range" CHECK(typeof("submission_images"."position") = 'integer' and "submission_images"."position" between 0 and 2),
	CONSTRAINT "submission_images_content_type_values" CHECK("submission_images"."content_type" in ('image/jpeg', 'image/png', 'image/webp')),
	CONSTRAINT "submission_images_byte_size_range" CHECK(typeof("submission_images"."byte_size") = 'integer' and "submission_images"."byte_size" between 1 and 5242880)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `submission_images_progress_position_unique` ON `submission_images` (`progress_id`,`position`);--> statement-breakpoint
CREATE TABLE `quiz_attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`progress_id` text NOT NULL,
	`quiz_revision` integer NOT NULL,
	`question_count` integer NOT NULL,
	`correct_count` integer NOT NULL,
	`passed` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`progress_id`) REFERENCES `progress`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "quiz_attempts_counts" CHECK(typeof("quiz_attempts"."question_count") = 'integer' and typeof("quiz_attempts"."correct_count") = 'integer' and "quiz_attempts"."question_count" between 1 and 10 and "quiz_attempts"."correct_count" between 0 and "quiz_attempts"."question_count"),
	CONSTRAINT "quiz_attempts_passed" CHECK("quiz_attempts"."passed" = ("quiz_attempts"."correct_count" = "quiz_attempts"."question_count"))
);
--> statement-breakpoint
CREATE INDEX `quiz_attempts_progress_id_idx` ON `quiz_attempts` (`progress_id`);--> statement-breakpoint
CREATE TABLE `quizzes` (
	`task_id` text PRIMARY KEY NOT NULL,
	`questions` text NOT NULL,
	`revision` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "quizzes_questions_json" CHECK(json_valid("quizzes"."questions") and json_type("quizzes"."questions") = 'array' and json_array_length("quizzes"."questions") between 1 and 10),
	CONSTRAINT "quizzes_revision_positive" CHECK(typeof("quizzes"."revision") = 'integer' and "quizzes"."revision" >= 1)
);
