-- drizzle-kit が生成した SQL を、D1 で流れるように手で直している（Issue #47。0004_point_entries.sql と同じ流儀）。
-- 生成されたままの SQL（PRAGMA foreign_keys=OFF → tasks の作り直し）は、行の入った DB で
-- 「FOREIGN KEY constraint failed」になって流れない（test/migration-0007.test.ts で確認した）。
-- 1. D1 では PRAGMA foreign_keys=OFF が効かないため、defer_foreign_keys を使う（外部キーの確認を最後にまとめる）。
-- 2. SQLite は CHECK を後から足せないので tasks を作り直す。旧 tasks を消すと、旧 tasks を参照している progress の行が
--    違反として数えられ、名前を付け替えても数え直されないので、defer_foreign_keys を付けても最後の確認で失敗する。
--    そこで tasks を参照する progress と、progress を参照する point_entries（自己参照あり）も作り直す。
--    新しい表どうしを __new_ の名前で参照させておき、旧表は参照する側から（point_entries → progress → tasks の順に）消してから
--    名前を変える（名前を変えると、ほかの表や自分自身からの参照先の名前も書き換わる）。
--    progress と point_entries の列・外部キー・CHECK は 0004 のときから変えていない（0007_snapshot.json と同じ）。
-- 3. 生成された CHECK は "__new_tasks"."title" のように表の名前付きで書かれる。名前を変えたときに書き換わらず
--    「no such column」で失敗する SQLite の版がある（0004 の注意書きの 3）ので、表の名前を付けない書き方にしている。
-- 4. 表を消すと索引も消えるので、名前を変えたあとに 0004・0005 と同じ文で作り直す。
-- 5. 既存の行に形式の違う closes_at があると、__new_tasks への写しで CHECK に失敗し、マイグレーション全体が取り消される。
--    値を勝手に NULL や別の形に直すことはしない（test/migration-0007-invalid.test.ts）。
-- 6. tasks_closes_at_format は、D1 が GLOB のパターンを 50 バイトまでに制限しているため、位置で 3 つに分けた GLOB にしている
--    （1 つにまとめると 92 バイトで「LIKE or GLOB pattern too complex」になる）。受け付ける形は YYYY-MM-DDTHH:MM:SS.sssZ だけ。
--    typeof で BLOB を、バイト数の長さ（length(cast(... as blob))）で NUL を含む値を断る（length は NUL の手前までしか数えない）。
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
	CONSTRAINT "tasks_growth_unlimited" CHECK("type" != 'growth' or ("capacity" is null and "closes_at" is null)),
	CONSTRAINT "tasks_closes_at_format" CHECK("closes_at" is null or (typeof("closes_at") = 'text' and length(cast("closes_at" as blob)) = 24 and substr("closes_at", 1, 10) GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' and substr("closes_at", 11, 9) GLOB 'T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]' and substr("closes_at", 20) GLOB '.[0-9][0-9][0-9]Z'))
);
--> statement-breakpoint
INSERT INTO `__new_tasks`("id", "title", "description", "reward_points", "created_at", "updated_at", "created_by", "status", "capacity", "closes_at", "type") SELECT "id", "title", "description", "reward_points", "created_at", "updated_at", "created_by", "status", "capacity", "closes_at", "type" FROM `tasks`;--> statement-breakpoint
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
CREATE TABLE `__new_point_entries` (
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
	FOREIGN KEY (`progress_id`) REFERENCES `__new_progress`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`reverses_entry_id`) REFERENCES `__new_point_entries`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "point_entries_reason_values" CHECK("reason" in ('task', 'reversal', 'adjustment')),
	CONSTRAINT "point_entries_points_integer" CHECK(typeof("points") = 'integer'),
	CONSTRAINT "point_entries_reason_fields" CHECK(("reason" = 'task' and "points" >= 1 and "progress_id" is not null and "reverses_entry_id" is null) or ("reason" = 'reversal' and "points" <= -1 and "progress_id" is not null and "reverses_entry_id" is not null) or ("reason" = 'adjustment' and "points" != 0 and "reverses_entry_id" is null)),
	CONSTRAINT "point_entries_task_title" CHECK("reason" = 'adjustment' or length("task_title") >= 1)
);
--> statement-breakpoint
INSERT INTO `__new_point_entries`("id", "user_id", "points", "reason", "progress_id", "reverses_entry_id", "task_title", "dedupe_key", "created_by", "created_at") SELECT "id", "user_id", "points", "reason", "progress_id", "reverses_entry_id", "task_title", "dedupe_key", "created_by", "created_at" FROM `point_entries`;--> statement-breakpoint
DROP TABLE `point_entries`;--> statement-breakpoint
DROP TABLE `progress`;--> statement-breakpoint
DROP TABLE `tasks`;--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;--> statement-breakpoint
ALTER TABLE `__new_progress` RENAME TO `progress`;--> statement-breakpoint
ALTER TABLE `__new_point_entries` RENAME TO `point_entries`;--> statement-breakpoint
CREATE UNIQUE INDEX `progress_active_task_user_unique` ON `progress` (`task_id`,`user_id`) WHERE "progress"."status" != 'released';--> statement-breakpoint
CREATE INDEX `progress_task_id_idx` ON `progress` (`task_id`);--> statement-breakpoint
CREATE INDEX `progress_user_active_created_at_id_idx` ON `progress` (`user_id`,`created_at`,`id`) WHERE "progress"."status" in ('in_progress', 'submitted');--> statement-breakpoint
CREATE UNIQUE INDEX `point_entries_dedupe_key_unique` ON `point_entries` (`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `point_entries_reverses_entry_id_unique` ON `point_entries` (`reverses_entry_id`);--> statement-breakpoint
CREATE INDEX `point_entries_created_at_id_idx` ON `point_entries` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `point_entries_user_id_created_at_id_idx` ON `point_entries` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `point_entries_progress_id_idx` ON `point_entries` (`progress_id`);
