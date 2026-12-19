-- drizzle-kit が生成した SQL を、D1 で流れるように手で直している（docs/encounter-design.html の「表の作り直しの手順」。
-- 0007_tasks_closes_at_check.sql と同じ流儀）。
-- 1. D1 では PRAGMA foreign_keys=OFF が効かないため、0004・0007 と同じく先頭で defer_foreign_keys を使う（外部キーの確認を最後にまとめる）。
--    生成された PRAGMA foreign_keys=OFF / ON は消した。
-- 2. devices と encounters を先に作る。新しい point_entries の encounter_id が encounters を参照するため。
-- 3. SQLite は CHECK を後から変えられないので、point_entries を __new_point_entries として作り直して入れ替える。
--    point_entries を参照するほかの表はないので、作り直すのは point_entries だけでよい（0007 と違い、progress・tasks は作り直さない）。
--    reverses_entry_id（自分自身への参照）の参照先は、古い point_entries ではなく __new_point_entries にする。
--    古い表を指したままだと、古い表を消したところで参照が切れ、最後の外部キーの確認で失敗する。
--    名前を変えると、参照先の名前も point_entries に書き換わる。
-- 4. 生成された CHECK は "__new_point_entries"."reason" のように表の名前付きで書かれる。SQLite の版によっては
--    名前を変えたときに書き換わらず失敗する（0004 の 3. を参照）ので、表の名前を付けない書き方にしている。
-- 5. 写しの INSERT … SELECT で、古い表に無い encounter_id を読もうとしていたのを外した。SQLite は "encounter_id" を
--    文字列として読み、エラーにならずに壊れた値が入るため。外したことで、既存の行の encounter_id は NULL になる。
-- 6. 索引（今ある 5 つと encounter_id の 1 つ）は、名前を変えたあとに作り直す。
-- 7. はじめは 0007 として作ったが、main に 0007〜0010 が先に入ったので 0011 に振り直した（中身は同じ）。
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL,
	`beacon_id` text NOT NULL,
	`api_key_hash` text NOT NULL,
	`user_id` text,
	`status` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "devices_label_length" CHECK(length("devices"."label") between 1 and 30),
	CONSTRAINT "devices_beacon_id_format" CHECK(length("devices"."beacon_id") = 12 and "devices"."beacon_id" not glob '*[^0-9a-f]*'),
	CONSTRAINT "devices_status_values" CHECK("devices"."status" in ('active', 'disabled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `devices_beacon_id_unique` ON `devices` (`beacon_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `devices_api_key_hash_unique` ON `devices` (`api_key_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `devices_user_id_unique` ON `devices` (`user_id`) WHERE "devices"."user_id" is not null;--> statement-breakpoint
CREATE TABLE `encounters` (
	`id` text PRIMARY KEY NOT NULL,
	`user_low_id` text NOT NULL,
	`user_high_id` text NOT NULL,
	`met_on` text NOT NULL,
	`met_at` text NOT NULL,
	`received_at` text NOT NULL,
	`observer_device_id` text NOT NULL,
	`peer_device_id` text NOT NULL,
	`rssi` integer,
	`duration_sec` integer,
	`granted_at` text,
	`granted_by` text,
	`cancelled_at` text,
	`cancelled_by` text,
	FOREIGN KEY (`user_low_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`user_high_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`observer_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`peer_device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`granted_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`cancelled_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "encounters_user_order" CHECK("encounters"."user_low_id" < "encounters"."user_high_id"),
	CONSTRAINT "encounters_granted_pair" CHECK("encounters"."granted_at" is not null or "encounters"."granted_by" is null),
	CONSTRAINT "encounters_cancelled_pair" CHECK("encounters"."cancelled_at" is not null or "encounters"."cancelled_by" is null)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `encounters_pair_day_unique` ON `encounters` (`user_low_id`,`user_high_id`,`met_on`) WHERE "encounters"."cancelled_at" is null;--> statement-breakpoint
CREATE INDEX `encounters_met_at_id_idx` ON `encounters` (`met_at`,`id`);--> statement-breakpoint
CREATE INDEX `encounters_pending_idx` ON `encounters` (`id`) WHERE "encounters"."granted_at" is null and "encounters"."cancelled_at" is null;--> statement-breakpoint
CREATE TABLE `__new_point_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`points` integer NOT NULL,
	`reason` text NOT NULL,
	`progress_id` text,
	`encounter_id` text,
	`reverses_entry_id` text,
	`task_title` text NOT NULL,
	`dedupe_key` text NOT NULL,
	`created_by` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`progress_id`) REFERENCES `progress`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`encounter_id`) REFERENCES `encounters`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`reverses_entry_id`) REFERENCES `__new_point_entries`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "point_entries_reason_values" CHECK("reason" in ('task', 'reversal', 'adjustment', 'encounter')),
	CONSTRAINT "point_entries_points_integer" CHECK(typeof("points") = 'integer'),
	CONSTRAINT "point_entries_reason_fields" CHECK(("reason" = 'task' and "points" >= 1 and "progress_id" is not null and "encounter_id" is null and "reverses_entry_id" is null) or ("reason" = 'encounter' and "points" >= 1 and "progress_id" is null and "encounter_id" is not null and "reverses_entry_id" is null) or ("reason" = 'reversal' and "points" <= -1 and (("progress_id" is not null and "encounter_id" is null) or ("progress_id" is null and "encounter_id" is not null)) and "reverses_entry_id" is not null) or ("reason" = 'adjustment' and "points" != 0 and "encounter_id" is null and "reverses_entry_id" is null)),
	CONSTRAINT "point_entries_task_title" CHECK("reason" = 'adjustment' or length("task_title") >= 1)
);
--> statement-breakpoint
INSERT INTO `__new_point_entries`("id", "user_id", "points", "reason", "progress_id", "reverses_entry_id", "task_title", "dedupe_key", "created_by", "created_at") SELECT "id", "user_id", "points", "reason", "progress_id", "reverses_entry_id", "task_title", "dedupe_key", "created_by", "created_at" FROM `point_entries`;--> statement-breakpoint
DROP TABLE `point_entries`;--> statement-breakpoint
ALTER TABLE `__new_point_entries` RENAME TO `point_entries`;--> statement-breakpoint
CREATE UNIQUE INDEX `point_entries_dedupe_key_unique` ON `point_entries` (`dedupe_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `point_entries_reverses_entry_id_unique` ON `point_entries` (`reverses_entry_id`);--> statement-breakpoint
CREATE INDEX `point_entries_created_at_id_idx` ON `point_entries` (`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `point_entries_user_id_created_at_id_idx` ON `point_entries` (`user_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `point_entries_progress_id_idx` ON `point_entries` (`progress_id`);--> statement-breakpoint
CREATE INDEX `point_entries_encounter_id_idx` ON `point_entries` (`encounter_id`);