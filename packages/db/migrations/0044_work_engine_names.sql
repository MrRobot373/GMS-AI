ALTER TABLE "work_task" ALTER COLUMN "engine" SET DEFAULT 'work';--> statement-breakpoint
-- Tasks saved under the engines' earlier ids (three letters for Work AI's, longer for Agent AI's) get the new ones.
UPDATE "work_task" SET "engine" = CASE WHEN length("engine") = 3 THEN 'work' ELSE 'agent' END WHERE "engine" NOT IN ('work', 'agent', 'claude', 'computer');
