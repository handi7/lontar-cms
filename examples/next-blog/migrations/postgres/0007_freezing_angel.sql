ALTER TABLE "authors" ADD COLUMN "location__lng" double precision;--> statement-breakpoint
ALTER TABLE "authors" ADD COLUMN "location__lat" double precision;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "tags" jsonb;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "postLayout" varchar(120) DEFAULT 'standard';--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "embedCode" text;--> statement-breakpoint
ALTER TABLE "posts" ADD COLUMN "structuredData" jsonb;--> statement-breakpoint
ALTER TABLE "site-settings" ADD COLUMN "featured__relation_to" varchar(255);--> statement-breakpoint
ALTER TABLE "site-settings" ADD COLUMN "featured__id" integer;