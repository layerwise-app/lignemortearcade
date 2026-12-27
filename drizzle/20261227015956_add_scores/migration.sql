CREATE TABLE `scores` (
	`id` text PRIMARY KEY,
	`day` text,
	`name` text NOT NULL,
	`total` integer NOT NULL,
	`combo` integer DEFAULT 0 NOT NULL,
	`kills` integer DEFAULT 0 NOT NULL,
	`headshots` integer DEFAULT 0 NOT NULL,
	`wave` integer DEFAULT 0 NOT NULL,
	`seconds` integer DEFAULT 0 NOT NULL,
	`difficulty` text DEFAULT 'normal' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `scores_day_total_idx` ON `scores` (`day`,`total`);