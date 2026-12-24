ALTER TABLE `photos` ADD `auto_post` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `photos` SET `auto_post` = 1 WHERE `source` = 'library' AND `id` NOT IN (SELECT `photo_id` FROM `posts`);
