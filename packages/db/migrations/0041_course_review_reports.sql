CREATE TABLE "course_lesson_report" (
	"id" text PRIMARY KEY DEFAULT gen_random_uuid()::text NOT NULL,
	"course_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"user_id" text,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_version" integer
);
--> statement-breakpoint
ALTER TABLE "course" ADD COLUMN "review" jsonb;--> statement-breakpoint
ALTER TABLE "course" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "course_lesson_state" ADD COLUMN "quiz_best" integer;--> statement-breakpoint
ALTER TABLE "course_lesson_state" ADD COLUMN "quiz_total" integer;--> statement-breakpoint
ALTER TABLE "course_lesson_report" ADD CONSTRAINT "course_lesson_report_course_id_course_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."course"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_lesson_report" ADD CONSTRAINT "course_lesson_report_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lesson_report_course_idx" ON "course_lesson_report" USING btree ("course_id","ordinal");