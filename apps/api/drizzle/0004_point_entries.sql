-- drizzle-kit が生成した SQL を、D1 で流れるように手で直している（Issue #28 の「4. データ」）。
-- 1. D1 では PRAGMA foreign_keys=OFF が効かないため、defer_foreign_keys を使う（外部キーの確認を最後にまとめる）。
-- 2. SQLite は CHECK の追加と、CHECK が参照する列の削除ができないので、tasks と progress を作り直す。
--    旧 tasks を消すときに progress の行が tasks を参照していると、restrict の外部キーで失敗する
--    （defer_foreign_keys を付けても、違反が残ったまま最後の確認で失敗する）。そこで新しい progress は __new_tasks を参照させておき、
--    旧 progress → 旧 tasks の順に消してから名前を変える（名前を変えると、参照先の名前も tasks に書き換わる）。
-- 3. 生成された CHECK は "__new_tasks"."title" のように表の名前付きで書かれる。SQLite の版によっては
--    名前を変えたときに書き換わらず「no such column」で失敗する（手元の sqlite3 3.54 で確認）ので、表の名前を付けない書き方にしている。
-- 4. tasks の写しで、旧表にない type 列を読もうとしていたのを外した。SQLite は "type" を文字列として読み、
--    CHECK で失敗するため。外したことで、既存の行は既定値の contribution になる。
-- 5. point_entries は、旧 progress を参照したまま旧表を消さないよう、作り直しが終わってから作る。
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__new_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`description` text NOT NULL,
	`reward_points` integer NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`created_by` text,
	`status` text DEFAULT 'open' NOT NULL,
	`capacity` integer,
	`closes_at` text,
	`type` text DEFAULT 'contribution' NOT NULL,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "tasks_title_length" CHECK(length("title") between 1 and 50),
	CONSTRAINT "tasks_description_length" CHECK(length("description") between 1 and 3000),
	CONSTRAINT "tasks_reward_points_range" CHECK(typeof("reward_points") = 'integer' and "reward_points" between 1 and 10000),
	CONSTRAINT "tasks_status_values" CHECK("status" in ('open', 'closed')),
	CONSTRAINT "tasks_capacity_range" CHECK("capacity" is null or (typeof("capacity") = 'integer' and "capacity" between 1 and 500)),
	CONSTRAINT "tasks_type_values" CHECK("type" in ('growth', 'contribution', 'real')),
	CONSTRAINT "tasks_growth_unlimited" CHECK("type" != 'growth' or ("capacity" is null and "closes_at" is null))
);
--> statement-breakpoint
INSERT INTO `__new_tasks`("id", "title", "description", "reward_points", "created_at", "updated_at", "created_by", "status", "capacity", "closes_at") SELECT "id", "title", "description", "reward_points", "created_at", "updated_at", "created_by", "status", "capacity", "closes_at" FROM `tasks`;--> statement-breakpoint
CREATE TABLE `__new_progress` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`released_reason` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `__new_tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "progress_status_values" CHECK("status" in ('in_progress', 'submitted', 'completed', 'released')),
	CONSTRAINT "progress_released_reason" CHECK(("status" = 'released' and "released_reason" is not null and "released_reason" in ('member', 'admin')) or ("status" != 'released' and "released_reason" is null))
);
--> statement-breakpoint
INSERT INTO `__new_progress`("id", "task_id", "user_id", "status", "released_reason", "created_at", "updated_at") SELECT "id", "task_id", "user_id", "status", "released_reason", "created_at", "updated_at" FROM `progress`;--> statement-breakpoint
DROP TABLE `progress`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
ALTER TABLE `__new_progress` RENAME TO `progress`;--> statement-breakpoint
CREATE UNIQUE INDEX `progress_active_task_user_unique` ON `progress` (`task_id`,`user_id`) WHERE "progress"."status" != 'released';--> statement-breakpoint
CREATE INDEX `progress_task_id_idx` ON `progress` (`task_id`);--> statement-breakpoint
CREATE TABLE `point_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`points` integer NOT NULL,
	`reason` text NOT NULL,
	`progress_id` text,
	`reverses_entry_id` text,
	`task_title` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`progress_id`) REFERENCES `progress`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`reverses_entry_id`) REFERENCES `point_entries`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "point_entries_reason_values" CHECK("point_entries"."reason" in ('task', 'reversal', 'adjustment')),
	CONSTRAINT "point_entries_points_integer" CHECK(typeof("point_entries"."points") = 'integer'),
	CONSTRAINT "point_entries_reason_fields" CHECK(("point_entries"."reason" = 'task' and "point_entries"."points" >= 1 and "point_entries"."progress_id" is not null and "point_entries"."reverses_entry_id" is null) or ("point_entries"."reason" = 'reversal' and "point_entries"."points" <= -1 and "point_entries"."progress_id" is not null and "point_entries"."reverses_entry_id" is not null) or ("point_entries"."reason" = 'adjustment' and "point_entries"."points" != 0 and "point_entries"."reverses_entry_id" is null)),
	CONSTRAINT "point_entries_task_title" CHECK("point_entries"."reason" = 'adjustment' or length("point_entries"."task_title") >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `point_entries_dedupe_key_unique` ON `point_entries` (`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `point_entries_reverses_entry_id_unique` ON `point_entries` (`reverses_entry_id`);--> statement-breakpoint
CREATE INDEX `point_entries_created_at_id_idx` ON `point_entries` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `point_entries_user_id_created_at_id_idx` ON `point_entries` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `point_entries_progress_id_idx` ON `point_entries` (`progress_id`);
