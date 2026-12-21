import { z } from "zod";
import { getDb, now } from "@/server/db";
import { body, HttpError, ordinalOf, route } from "@/server/http";

const stateSchema = z.object({
  completed: z.boolean().optional(),
  bookmarked: z.boolean().optional(),
  note: z.string().max(20_000).optional(),
  /** A quiz result: the best one is kept. */
  quiz: z.object({ score: z.number().int().min(0), total: z.number().int().min(1).max(20) }).refine((q) => q.score <= q.total).optional(),
});

/** Your progress on a lesson: done, bookmarked, your notes, your best quiz score. */
export const PUT = route<{ id: string; n: string }>(async (req, { id, n }) => {
  const ordinal = ordinalOf(n);
  const u = await body(req, stateSchema);
  const d = getDb();
  if (!d.prepare("select 1 from lesson where course_id = ? and ordinal = ?").get(id, ordinal)) throw new HttpError(404, "Lesson not found.");
  d.prepare("insert into lesson_state (course_id, ordinal, updated_at) values (?, ?, ?) on conflict (course_id, ordinal) do nothing").run(id, ordinal, now());
  if (u.completed !== undefined) d.prepare("update lesson_state set completed_at = ?, updated_at = ? where course_id = ? and ordinal = ?").run(u.completed ? now() : null, now(), id, ordinal);
  if (u.bookmarked !== undefined) d.prepare("update lesson_state set bookmarked_at = ?, updated_at = ? where course_id = ? and ordinal = ?").run(u.bookmarked ? now() : null, now(), id, ordinal);
  if (u.note !== undefined) d.prepare("update lesson_state set note = ?, updated_at = ? where course_id = ? and ordinal = ?").run(u.note, now(), id, ordinal);
  if (u.quiz)
    d.prepare("update lesson_state set quiz_best = max(coalesce(quiz_best, 0), ?), quiz_total = ?, updated_at = ? where course_id = ? and ordinal = ?").run(u.quiz.score, u.quiz.total, now(), id, ordinal);
  return { ok: true };
});
