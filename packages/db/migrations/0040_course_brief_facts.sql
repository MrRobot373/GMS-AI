ALTER TYPE "public"."course_level" ADD VALUE 'full';--> statement-breakpoint
ALTER TABLE "course" ADD COLUMN "brief" text;--> statement-breakpoint
ALTER TABLE "course" ADD COLUMN "lesson_count" integer;--> statement-breakpoint
ALTER TABLE "course" ADD COLUMN "facts" jsonb;