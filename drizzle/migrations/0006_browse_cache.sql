CREATE TABLE `browse_cache` (
	`cache_key` text PRIMARY KEY NOT NULL,
	`library_id` integer,
	`folder_id` integer,
	`payload` text NOT NULL,
	`cache_version` integer NOT NULL,
	`created_at` text NOT NULL,
	`last_accessed_at` text NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `library`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`folder_id`) REFERENCES `album`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `browse_cache_library_idx` ON `browse_cache` (`library_id`);
--> statement-breakpoint
CREATE INDEX `browse_cache_folder_idx` ON `browse_cache` (`folder_id`);
