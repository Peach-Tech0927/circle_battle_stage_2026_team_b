-- 通知の種類に encounter_granted（出会いのポイントが付いた）を足す。drizzle-kit が生成した SQL を、D1 で流れ、行と既読と続き番号が
-- 残るように手で直している（0007_tasks_closes_at_check.sql・0011_encounters.sql と同じ流儀。確かめるテストは test/migration-0012.test.ts）。
-- 1. D1 では PRAGMA foreign_keys=OFF が効かないため、0007・0011 と同じく先頭で defer_foreign_keys を使う（外部キーの確認を最後にまとめる）。
--    生成された PRAGMA foreign_keys=OFF / ON は消した。
-- 2. SQLite は CHECK を後から変えられないので、notifications を __new_notifications として作り直して入れ替える。
--    生成されたままの SQL（notifications だけの作り直し）では、古い notifications を消したときに、それを参照する notification_reads の行が
--    ON DELETE CASCADE で全部消え、既読がすべて未読に戻る（DROP TABLE は消す前に暗黙の DELETE をし、外部キーの動作も走る。
--    defer_foreign_keys が遅らせるのは違反の確認だけ）。そこで notification_reads も __new_notification_reads として作り直し、
--    新しい通知の表を参照させてから、古い表を参照する側から（notification_reads → notifications の順に）消す。
--    名前を変えると、参照先の名前も notifications に書き換わる。notification_reads の列・外部キーは 0009 のときから変えていない。
-- 3. 既読の行の参照先（notifications.id）には一意の索引が要る（無いと「foreign key mismatch」になる）。索引の名前は DB 全体で一意で、
--    古い表の notifications_id_unique がまだあるので、新しい表には仮の名前（__new_notifications_id_unique）で作って既読の行を写し、
--    古い表を消して名前を変えたあとに、本来の名前で作り直してから仮の索引を消す（参照先の索引が無い時間を作らない）。
-- 4. seq は値をそのまま写す（users.notifications_read_seq の境界と、続きのカーソルが seq を使うため）。
--    AUTOINCREMENT の続き番号（sqlite_sequence）は、写した最大の seq ではなく、古い表の値を引き継ぐ。いちばん新しい通知を消したあとは
--    古い表の値のほうが大きく、写した最大の seq から振り直すと、消した番号が使い回されて「その番号まで既読」の人に新しい通知が既読に見えるため。
--    sqlite_sequence には直接書かない（本番の D1 で書き込めるかを確かめられていないため）。代わりに、古い表の続き番号が写した最大の seq より
--    大きいときだけ、その番号で仮の行（id = __seq_placeholder）を新しい表に入れてすぐ消す。AUTOINCREMENT は、入れたことのある最大の番号を覚える。
--    名前を変えると sqlite_sequence の名前も書き換わる。
-- 5. 生成された CHECK は "__new_notifications"."kind" のように表の名前付きで書かれる。SQLite の版によっては名前を変えたときに
--    書き換わらず失敗する（0004 の注意書きの 3）ので、表の名前を付けない書き方にしている。
-- 6. 表を消すと索引も消えるので、名前を変えたあとに 0009 と同じ文で作り直す。
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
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
	CONSTRAINT "notifications_kind_values" CHECK("kind" in ('announcement', 'task_published', 'approved', 'rejected', 'removed', 'reversed', 'encounter_granted')),
	CONSTRAINT "notifications_kind_fields" CHECK(("kind" = 'announcement' and "recipient_id" is null and "task_id" is null and "body" is not null and "points" is null) or ("kind" = 'task_published' and "recipient_id" is null and "task_id" is not null and "body" is null and "points" is not null and "points" >= 1) or ("kind" = 'approved' and "recipient_id" is not null and "task_id" is not null and "body" is null and "points" is not null and "points" >= 1) or ("kind" = 'reversed' and "recipient_id" is not null and "task_id" is not null and "body" is null and "points" is not null and "points" <= -1) or ("kind" in ('rejected', 'removed') and "recipient_id" is not null and "task_id" is not null and "body" is null and "points" is null) or ("kind" = 'encounter_granted' and "recipient_id" is not null and "task_id" is null and "body" is null and "points" is not null and "points" >= 1)),
	CONSTRAINT "notifications_title_length" CHECK(length("title") between 1 and 50),
	CONSTRAINT "notifications_body_length" CHECK("body" is null or length("body") between 1 and 3000),
	CONSTRAINT "notifications_points_integer" CHECK("points" is null or typeof("points") = 'integer')
);
--> statement-breakpoint
INSERT INTO `__new_notifications`("seq", "id", "kind", "recipient_id", "task_id", "title", "body", "points", "created_by", "created_at", "updated_at") SELECT "seq", "id", "kind", "recipient_id", "task_id", "title", "body", "points", "created_by", "created_at", "updated_at" FROM `notifications`;--> statement-breakpoint
INSERT INTO `__new_notifications`("seq", "id", "kind", "recipient_id", "task_id", "title", "body", "points", "created_by", "created_at", "updated_at") SELECT s.`seq`, '__seq_placeholder', 'announcement', NULL, NULL, '-', '-', NULL, NULL, '', '' FROM `sqlite_sequence` AS s WHERE s.`name` = 'notifications' AND s.`seq` > (SELECT coalesce(max(`seq`), 0) FROM `notifications`);--> statement-breakpoint
DELETE FROM `__new_notifications` WHERE `id` = '__seq_placeholder';--> statement-breakpoint
CREATE UNIQUE INDEX `__new_notifications_id_unique` ON `__new_notifications` (`id`);--> statement-breakpoint
CREATE TABLE `__new_notification_reads` (
	`user_id` text NOT NULL,
	`notification_id` text NOT NULL,
	`read_at` text NOT NULL,
	PRIMARY KEY(`user_id`, `notification_id`),
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`notification_id`) REFERENCES `__new_notifications`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_notification_reads`("user_id", "notification_id", "read_at") SELECT "user_id", "notification_id", "read_at" FROM `notification_reads`;--> statement-breakpoint
DROP TABLE `notification_reads`;--> statement-breakpoint
DROP TABLE `notifications`;--> statement-breakpoint
ALTER TABLE `__new_notifications` RENAME TO `notifications`;--> statement-breakpoint
ALTER TABLE `__new_notification_reads` RENAME TO `notification_reads`;--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_id_unique` ON `notifications` (`id`);--> statement-breakpoint
DROP INDEX `__new_notifications_id_unique`;--> statement-breakpoint
CREATE INDEX `notifications_recipient_seq_idx` ON `notifications` (`recipient_id`,`seq`);--> statement-breakpoint
CREATE INDEX `notifications_task_id_idx` ON `notifications` (`task_id`);--> statement-breakpoint
CREATE INDEX `notification_reads_notification_id_idx` ON `notification_reads` (`notification_id`);
