ALTER TABLE `image` ADD `source_path` text;--> statement-breakpoint
UPDATE `image` SET `source_path` = `normalized_path` WHERE `source_path` IS NULL;
