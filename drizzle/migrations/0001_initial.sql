CREATE TABLE `album` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`library_id` integer NOT NULL,
	`name` text NOT NULL,
	`normalized_path` text NOT NULL,
	`sort_key` text NOT NULL,
	`image_count` integer DEFAULT 0 NOT NULL,
	`cover_image_id` integer,
	`status` text DEFAULT 'active' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `library`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `album_path_idx` ON `album` (`normalized_path`);--> statement-breakpoint
CREATE INDEX `album_library_idx` ON `album` (`library_id`);--> statement-breakpoint
CREATE INDEX `album_status_idx` ON `album` (`status`);--> statement-breakpoint
CREATE TABLE `deletion_audit` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`resource_type` text NOT NULL,
	`resource_id` integer NOT NULL,
	`original_path` text,
	`status` text NOT NULL,
	`error_message` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_resource_idx` ON `deletion_audit` (`resource_type`,`resource_id`);--> statement-breakpoint
CREATE TABLE `image` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`album_id` integer NOT NULL,
	`filename` text NOT NULL,
	`normalized_path` text NOT NULL,
	`size` integer NOT NULL,
	`mtime` integer NOT NULL,
	`width` integer,
	`height` integer,
	`format` text,
	`status` text DEFAULT 'active' NOT NULL,
	`sort_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`album_id`) REFERENCES `album`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `image_path_idx` ON `image` (`normalized_path`);--> statement-breakpoint
CREATE INDEX `image_album_idx` ON `image` (`album_id`);--> statement-breakpoint
CREATE INDEX `image_status_idx` ON `image` (`status`);--> statement-breakpoint
CREATE INDEX `image_album_status_idx` ON `image` (`album_id`,`status`);--> statement-breakpoint
CREATE TABLE `image_variant` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`image_id` integer NOT NULL,
	`variant_kind` text NOT NULL,
	`file_path` text NOT NULL,
	`width` integer,
	`height` integer,
	`format` text NOT NULL,
	`file_size` integer,
	`cache_key` text NOT NULL,
	`transformer_version` integer NOT NULL,
	`last_accessed_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`image_id`) REFERENCES `image`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `variant_cache_key_idx` ON `image_variant` (`cache_key`);--> statement-breakpoint
CREATE INDEX `variant_image_idx` ON `image_variant` (`image_id`);--> statement-breakpoint
CREATE TABLE `library` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`trash_capability` text DEFAULT 'unknown' NOT NULL,
	`trash_reason` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_path_idx` ON `library` (`path`);--> statement-breakpoint
CREATE TABLE `library_image` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`library_id` integer NOT NULL,
	`image_id` integer NOT NULL,
	`normalized_path` text NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `library`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`image_id`) REFERENCES `image`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `library_image_path_idx` ON `library_image` (`normalized_path`);--> statement-breakpoint
CREATE INDEX `library_image_library_idx` ON `library_image` (`library_id`);--> statement-breakpoint
CREATE TABLE `scan_error` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`scan_job_id` integer NOT NULL,
	`file_path` text,
	`error_code` text NOT NULL,
	`error_message` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`scan_job_id`) REFERENCES `scan_job`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `scan_error_job_idx` ON `scan_error` (`scan_job_id`);--> statement-breakpoint
CREATE TABLE `scan_job` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`library_id` integer NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`total_files` integer DEFAULT 0 NOT NULL,
	`scanned_files` integer DEFAULT 0 NOT NULL,
	`error_count` integer DEFAULT 0 NOT NULL,
	`started_at` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`library_id`) REFERENCES `library`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `scan_job_library_idx` ON `scan_job` (`library_id`);--> statement-breakpoint
CREATE INDEX `scan_job_status_idx` ON `scan_job` (`status`);