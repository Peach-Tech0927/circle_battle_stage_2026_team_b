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
CREATE TABLE `notifications` (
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
	CONSTRAINT "notifications_kind_values" CHECK("notifications"."kind" in ('announcement', 'task_published', 'approved', 'rejected', 'removed', 'reversed')),
	CONSTRAINT "notifications_kind_fields" CHECK(("notifications"."kind" = 'announcement' and "notifications"."recipient_id" is null and "notifications"."task_id" is null and "notifications"."body" is not null and "notifications"."points" is null) or ("notifications"."kind" = 'task_published' and "notifications"."recipient_id" is null and "notifications"."task_id" is not null and "notifications"."body" is null and "notifications"."points" is not null and "notifications"."points" >= 1) or ("notifications"."kind" = 'approved' and "notifications"."recipient_id" is not null and "notifications"."task_id" is not null and "notifications"."body" is null and "notifications"."points" is not null and "notifications"."points" >= 1) or ("notifications"."kind" = 'reversed' and "notifications"."recipient_id" is not null and "notifications"."task_id" is not null and "notifications"."body" is null and "notifications"."points" is not null and "notifications"."points" <= -1) or ("notifications"."kind" in ('rejected', 'removed') and "notifications"."recipient_id" is not null and "notifications"."task_id" is not null and "notifications"."body" is null and "notifications"."points" is null)),
	CONSTRAINT "notifications_title_length" CHECK(length("notifications"."title") between 1 and 50),
	CONSTRAINT "notifications_body_length" CHECK("notifications"."body" is null or length("notifications"."body") between 1 and 3000),
	CONSTRAINT "notifications_points_integer" CHECK("notifications"."points" is null or typeof("notifications"."points") = 'integer')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_id_unique` ON `notifications` (`id`);--> statement-breakpoint
CREATE INDEX `notifications_recipient_seq_idx` ON `notifications` (`recipient_id`,`seq`);--> statement-breakpoint
CREATE INDEX `notifications_task_id_idx` ON `notifications` (`task_id`);--> statement-breakpoint
ALTER TABLE `users` ADD `notifications_read_seq` integer DEFAULT 0 NOT NULL;