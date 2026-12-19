-- drizzle-kit が生成した SQL を、手で直している（Issue #78 の差し戻し）。
-- 生成されたままの SQL は、notifications と progress の両方を PRAGMA foreign_keys=OFF で作り直す。D1 ではこの PRAGMA が効かない（0007 の注意書きの 1）。
-- 1. progress は作り直さず、null を許す列を 2 つ ADD COLUMN で足す（0008 と同じ理由）。日時と理由を組で持つ決まりは、あとに足す列の CHECK に付ける。
--    既存の行はどちらも NULL なので必ず通る。
-- 2. notifications は kind の CHECK を変えるので作り直す。そのまま DROP すると、notification_reads の ON DELETE CASCADE で既読がすべて消える。
--    先に既読を外部キーのない表（__old_notification_reads）へ写して notification_reads を消し、入れ替えたあとに作り直して戻す。
--    notifications を参照する表はほかにないので、defer_foreign_keys は要らない。
-- 3. seq は「その番号まで既読」（users.notifications_read_seq）の境界と、一覧の続きのカーソルに使うので、番号を使い回してはいけない。
--    作り直すと AUTOINCREMENT の次の番号は「残っている行の最大 + 1」に戻り、いちばん新しい通知を消したあとだと使い回しになる。
--    そこで、いまの表が最後に振った番号（sqlite_sequence）のほうが大きいときは、その番号の行を一度入れて消し、続きから振らせる。
-- 4. CHECK には表の名前を付けない（0007 の注意書きの 3）。
ALTER TABLE `progress` ADD COLUMN `returned_at` text;--> statement-breakpoint
ALTER TABLE `progress` ADD COLUMN `returned_note` text CONSTRAINT "progress_returned_note" CHECK(("returned_at" is null and "returned_note" is null) or ("returned_at" is not null and "returned_note" is not null and length("returned_note") between 1 and 200));--> statement-breakpoint
CREATE TABLE `__new_notifications` (
	`seq` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`id` text NOT NULL,
	`kind` text NOT NULL,
	`recipient_id` text,
	`task_id` text,
	`title` text NOT NULL,
	`body` text,
	`points` integer,
	`created_by` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`recipient_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "notifications_kind_values" CHECK("kind" in ('announcement', 'task_published', 'approved', 'rejected', 'removed', 'reversed', 'encounter_granted', 'returned')),
	CONSTRAINT "notifications_kind_fields" CHECK(("kind" = 'announcement' and "recipient_id" is null and "task_id" is null and "body" is not null and "points" is null) or ("kind" = 'task_published' and "recipient_id" is null and "task_id" is not null and "body" is null and "points" is not null and "points" >= 1) or ("kind" = 'approved' and "recipient_id" is not null and "task_id" is not null and "body" is null and "points" is not null and "points" >= 1) or ("kind" = 'reversed' and "recipient_id" is not null and "task_id" is not null and "body" is null and "points" is not null and "points" <= -1) or ("kind" in ('rejected', 'removed', 'returned') and "recipient_id" is not null and "task_id" is not null and "body" is null and "points" is null) or ("kind" = 'encounter_granted' and "recipient_id" is not null and "task_id" is null and "body" is null and "points" is not null and "points" >= 1)),
	CONSTRAINT "notifications_title_length" CHECK(length("title") between 1 and 50),
	CONSTRAINT "notifications_body_length" CHECK("body" is null or length("body") between 1 and 3000),
	CONSTRAINT "notifications_points_integer" CHECK("points" is null or typeof("points") = 'integer')
);
--> statement-breakpoint
INSERT INTO `__new_notifications`("seq", "id", "kind", "recipient_id", "task_id", "title", "body", "points", "created_by", "created_at", "updated_at") SELECT "seq", "id", "kind", "recipient_id", "task_id", "title", "body", "points", "created_by", "created_at", "updated_at" FROM `notifications`;--> statement-breakpoint
INSERT INTO `__new_notifications`("seq", "id", "kind", "title", "body", "created_at", "updated_at") SELECT "seq", '__keep_seq', 'announcement', '-', '-', '', '' FROM `sqlite_sequence` WHERE "name" = 'notifications' AND "seq" > (SELECT coalesce(max("seq"), 0) FROM `__new_notifications`);--> statement-breakpoint
DELETE FROM `__new_notifications` WHERE "id" = '__keep_seq';--> statement-breakpoint
CREATE TABLE `__old_notification_reads` (
	`user_id` text NOT NULL,
	`notification_id` text NOT NULL,
	`read_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `__old_notification_reads`("user_id", "notification_id", "read_at") SELECT "user_id", "notification_id", "read_at" FROM `notification_reads`;--> statement-breakpoint
DROP TABLE `notification_reads`;--> statement-breakpoint
DROP TABLE `notifications`;--> statement-breakpoint
ALTER TABLE `__new_notifications` RENAME TO `notifications`;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_id_unique` ON `notifications` (`id`);--> statement-breakpoint
CREATE INDEX `notifications_recipient_seq_idx` ON `notifications` (`recipient_id`,`seq`);--> statement-breakpoint
CREATE INDEX `notifications_task_id_idx` ON `notifications` (`task_id`);--> statement-breakpoint
CREATE TABLE `notification_reads` (
	`user_id` text NOT NULL,
	`notification_id` text NOT NULL,
	`read_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `notification_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`notification_id`) REFERENCES `notifications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `notification_reads_notification_id_idx` ON `notification_reads` (`notification_id`);--> statement-breakpoint
INSERT INTO `notification_reads`("user_id", "notification_id", "read_at") SELECT "user_id", "notification_id", "read_at" FROM `__old_notification_reads`;--> statement-breakpoint
DROP TABLE `__old_notification_reads`;
