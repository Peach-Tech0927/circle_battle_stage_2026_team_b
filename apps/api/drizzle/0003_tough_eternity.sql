CREATE TABLE `progress` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`user_id` text NOT NULL,
	`status` text DEFAULT 'in_progress' NOT NULL,
	`released_reason` text,
	`awarded_points` integer,
	`completed_at` text,
	`approved_by` text,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "progress_awarded_points_range" CHECK(typeof("progress"."awarded_points") = 'integer' and "progress"."awarded_points" between 1 and 10000),
	CONSTRAINT "progress_status_values" CHECK("progress"."status" in ('in_progress', 'submitted', 'completed', 'released')),
	CONSTRAINT "progress_released_reason" CHECK(("progress"."status" = 'released' and "progress"."released_reason" is not null and "progress"."released_reason" in ('member', 'admin')) or ("progress"."status" != 'released' and "progress"."released_reason" is null)),
	CONSTRAINT "progress_completion_fields" CHECK(("progress"."status" = 'completed' and "progress"."awarded_points" is not null and typeof("progress"."awarded_points") = 'integer' and "progress"."awarded_points" between 1 and 10000 and "progress"."completed_at" is not null) or ("progress"."status" != 'completed' and "progress"."awarded_points" is null and "progress"."completed_at" is null and "progress"."approved_by" is null))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `progress_active_task_user_unique` ON `progress` (`task_id`,`user_id`) WHERE "progress"."status" != 'released';