ALTER TABLE `devices` ADD `join_ip_hash` text;--> statement-breakpoint
ALTER TABLE `settings` ADD `open_join` integer DEFAULT true NOT NULL;