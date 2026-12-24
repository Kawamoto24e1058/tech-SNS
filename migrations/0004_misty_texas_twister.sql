ALTER TABLE `invites` ADD `kind` text DEFAULT 'temp' NOT NULL;--> statement-breakpoint
ALTER TABLE `invites` ADD `code_ciphertext` text;--> statement-breakpoint
ALTER TABLE `invites` ADD `code_iv` text;