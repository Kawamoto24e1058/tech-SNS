ALTER TABLE `devices` ADD `trusted` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `source` text DEFAULT 'device' NOT NULL;--> statement-breakpoint
ALTER TABLE `photos` ADD `uploaded_by` text REFERENCES users(id);