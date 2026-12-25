ALTER TABLE `authors` ADD `location__lng` double;--> statement-breakpoint
ALTER TABLE `authors` ADD `location__lat` double;--> statement-breakpoint
ALTER TABLE `posts` ADD `tags` json;--> statement-breakpoint
ALTER TABLE `posts` ADD `postLayout` varchar(120) DEFAULT 'standard';--> statement-breakpoint
ALTER TABLE `posts` ADD `embedCode` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `structuredData` json;--> statement-breakpoint
ALTER TABLE `site-settings` ADD `featured__relation_to` varchar(255);--> statement-breakpoint
ALTER TABLE `site-settings` ADD `featured__id` int;