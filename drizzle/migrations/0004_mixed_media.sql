ALTER TABLE `library` ADD `scan_videos` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `direct_video_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `video_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `direct_media_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `media_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `album` ADD `cover_media_type` text;--> statement-breakpoint
UPDATE `album`
SET `direct_media_count` = `direct_image_count`,
    `media_count` = `image_count`,
    `cover_media_type` = CASE
      WHEN `cover_image_id` IS NOT NULL THEN 'image'
      ELSE NULL
    END;--> statement-breakpoint
ALTER TABLE `image` ADD `media_type` text DEFAULT 'image' NOT NULL;--> statement-breakpoint
ALTER TABLE `image` ADD `duration_ms` integer;--> statement-breakpoint
ALTER TABLE `scan_job` ADD `image_files` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `scan_job` ADD `video_files` integer DEFAULT 0 NOT NULL;
