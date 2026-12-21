DROP INDEX `invite_codes_code`;--> statement-breakpoint
CREATE INDEX `download_history_user_series` ON `download_history` (`user_id`,`series_id`);--> statement-breakpoint
CREATE INDEX `favorites_user_created` ON `favorites` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `favorites_user_date` ON `favorites` (`user_id`,`public_date`);--> statement-breakpoint
CREATE INDEX `session_expiresAt_idx` ON `session` (`expires_at`);