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
