ALTER TABLE "organization" ADD COLUMN "storage_settings" jsonb;--> statement-breakpoint
ALTER TABLE "project" ADD COLUMN "storage_limit_mb" integer;--> statement-breakpoint
ALTER TABLE "user" ADD COLUMN "storage_limit_mb" integer;