ALTER TABLE `album` ADD `library_root_id` integer REFERENCES `library_root`(`id`) ON UPDATE no action ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `album` ADD `parent_id` integer REFERENCES `album`(`id`) ON UPDATE no action ON DELETE restrict;--> statement-breakpoint
ALTER TABLE `album` ADD `depth` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `direct_image_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `child_folder_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
UPDATE `album`
SET `library_root_id` = (
	SELECT `library_root`.`id`
	FROM `library_root`
	WHERE `library_root`.`library_id` = `album`.`library_id`
		AND (
			`album`.`normalized_path` = `library_root`.`normalized_path`
			OR instr(`album`.`normalized_path`, rtrim(`library_root`.`normalized_path`, '/') || '/') = 1
		)
	ORDER BY length(`library_root`.`normalized_path`) DESC
	LIMIT 1
),
`direct_image_count` = `image_count`;--> statement-breakpoint
CREATE INDEX `album_root_parent_idx` ON `album` (`library_root_id`,`parent_id`,`status`,`sort_key`,`id`);--> statement-breakpoint
CREATE INDEX `album_parent_status_idx` ON `album` (`parent_id`,`status`);
