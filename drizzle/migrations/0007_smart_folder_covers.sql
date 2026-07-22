CREATE TABLE `app_setting` (
	`id` integer PRIMARY KEY NOT NULL,
	`smart_folder_covers_enabled` integer DEFAULT 0 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
INSERT INTO `app_setting` (`id`, `smart_folder_covers_enabled`, `updated_at`) VALUES (1, 0, CURRENT_TIMESTAMP);
--> statement-breakpoint
CREATE TABLE `image_face_analysis` (
	`image_id` integer PRIMARY KEY NOT NULL,
	`source_size` integer NOT NULL,
	`source_mtime` integer NOT NULL,
	`model_version` text NOT NULL,
	`status` text NOT NULL,
	`faces_json` text NOT NULL,
	`analyzed_at` text NOT NULL,
	FOREIGN KEY (`image_id`) REFERENCES `image`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `album` ADD `smart_cover_image_id` integer;
--> statement-breakpoint
ALTER TABLE `album` ADD `smart_cover_crop_json` text;
--> statement-breakpoint
ALTER TABLE `album` ADD `smart_cover_updated_at` text;
