ALTER TABLE `image` ADD `is_favorite` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `image_favorite_idx` ON `image` (`is_favorite`, `status`, `media_type`, `updated_at`, `id`);
