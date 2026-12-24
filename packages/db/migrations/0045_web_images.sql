CREATE TABLE "web_image" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"url" text NOT NULL,
	"storage_key" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	"size_bytes" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "course_lesson" ADD COLUMN "images" jsonb;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "images" jsonb;--> statement-breakpoint
CREATE UNIQUE INDEX "web_image_url_idx" ON "web_image" USING btree ("url");--> statement-breakpoint
CREATE INDEX "web_image_used_idx" ON "web_image" USING btree ("used_at");