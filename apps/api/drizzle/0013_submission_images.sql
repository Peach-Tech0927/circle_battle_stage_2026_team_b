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
CREATE UNIQUE INDEX `submission_images_progress_position_unique` ON `submission_images` (`progress_id`,`position`);