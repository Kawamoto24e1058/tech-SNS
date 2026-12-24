ALTER TABLE `photos` ADD `format` text DEFAULT 'story' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `caption` text;--> statement-breakpoint
ALTER TABLE `photos` ADD `has_text` integer DEFAULT false NOT NULL;