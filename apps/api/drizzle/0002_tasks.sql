CREATE TABLE `tasks` (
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
	FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "tasks_title_length" CHECK(length("tasks"."title") between 1 and 50),
	CONSTRAINT "tasks_description_length" CHECK(length("tasks"."description") between 1 and 3000),
	CONSTRAINT "tasks_reward_points_range" CHECK(typeof("tasks"."reward_points") = 'integer' and "tasks"."reward_points" between 1 and 10000),
	CONSTRAINT "tasks_status_values" CHECK("tasks"."status" in ('open', 'closed')),
	CONSTRAINT "tasks_capacity_range" CHECK("tasks"."capacity" is null or (typeof("tasks"."capacity") = 'integer' and "tasks"."capacity" between 1 and 500))
);
