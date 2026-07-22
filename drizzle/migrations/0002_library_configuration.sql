ALTER TABLE `library` ADD `type` text DEFAULT 'album' NOT NULL;--> statement-breakpoint
ALTER TABLE `library` ADD `recursive` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `library` ADD `enabled` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `library` ADD `exclude_patterns` text;--> statement-breakpoint
CREATE TABLE `library_root` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`library_id` integer NOT NULL,
	`normalized_path` text NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `library`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
CREATE UNIQUE INDEX `library_root_path_idx` ON `library_root` (`normalized_path`);--> statement-breakpoint
CREATE INDEX `library_root_library_idx` ON `library_root` (`library_id`);--> statement-breakpoint
INSERT INTO `library_root` (`library_id`, `normalized_path`)
SELECT `id`, `path` FROM `library`;
