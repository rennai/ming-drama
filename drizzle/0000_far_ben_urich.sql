CREATE TABLE `announcements` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`level` text DEFAULT 'normal' NOT NULL,
	`content` text NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `download_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`series_id` text NOT NULL,
	`series_title` text NOT NULL,
	`ep` integer NOT NULL,
	`quality` text NOT NULL,
	`file_name` text DEFAULT '' NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `download_history_user_time` ON `download_history` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `favorites` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`series_id` text NOT NULL,
	`source` text DEFAULT 'hongguo' NOT NULL,
	`title` text NOT NULL,
	`cover` text DEFAULT '' NOT NULL,
	`public_date` text,
	`heart_eps` text DEFAULT '[]' NOT NULL,
	`tags` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `favorites_user_series` ON `favorites` (`user_id`,`series_id`,`source`);--> statement-breakpoint
CREATE TABLE `invite_codes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`created_by` text NOT NULL,
	`max_uses` integer DEFAULT 1 NOT NULL,
	`uses` integer DEFAULT 0 NOT NULL,
	`expires_at` integer,
	`disabled` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `invite_codes_code_unique` ON `invite_codes` (`code`);--> statement-breakpoint
CREATE INDEX `invite_codes_code` ON `invite_codes` (`code`);--> statement-breakpoint
CREATE TABLE `player_prefs` (
	`user_id` text PRIMARY KEY NOT NULL,
	`prefs` text DEFAULT '{}' NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `search_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`keyword` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `search_history_user_kw` ON `search_history` (`user_id`,`keyword`);--> statement-breakpoint
CREATE INDEX `search_history_user_time` ON `search_history` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `system_config` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `watch_history` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`series_id` text NOT NULL,
	`source` text DEFAULT 'hongguo' NOT NULL,
	`title` text NOT NULL,
	`cover` text DEFAULT '' NOT NULL,
	`total_eps` integer DEFAULT 0 NOT NULL,
	`updated_eps` integer DEFAULT 0 NOT NULL,
	`last_ep` integer DEFAULT 1 NOT NULL,
	`position_sec` integer DEFAULT 0 NOT NULL,
	`duration_sec` integer DEFAULT 0 NOT NULL,
	`done` integer DEFAULT false NOT NULL,
	`red_dots` integer DEFAULT 0 NOT NULL,
	`group_state` text DEFAULT 'auto' NOT NULL,
	`group_key` text,
	`updated_at` integer NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `watch_history_user_series` ON `watch_history` (`user_id`,`series_id`,`source`);--> statement-breakpoint
CREATE INDEX `watch_history_user_time` ON `watch_history` (`user_id`,`updated_at`);