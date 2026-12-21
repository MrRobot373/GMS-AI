import { z } from "zod";
import { getDb, now } from "@/server/db";
import { body, HttpError, route } from "@/server/http";
import { getCourse } from "@/server/queries";

export const GET = route<{ id: string }>((_req, { id }) => {
  const c = getCourse(id);
  if (!c) throw new HttpError(404, "Course not found.");
  return c;
});

const updateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  archived: z.boolean().optional(),
  /** The lesson the person opened last: the course list's Continue goes there. */
  lastLesson: z.number().int().min(0).max(200).optional(),
});

export const PATCH = route<{ id: string }>(async (req, { id }) => {
  const u = await body(req, updateSchema);
  const d = getDb();
  if (!d.prepare("select 1 from course where id = ?").get(id)) throw new HttpError(404, "Course not found.");
  if (u.title !== undefined) d.prepare("update course set title = ?, updated_at = ? where id = ?").run(u.title, now(), id);
  if (u.tags !== undefined) d.prepare("update course set tags = ? where id = ?").run(JSON.stringify([...new Set(u.tags)]), id);
  if (u.archived !== undefined) d.prepare("update course set archived_at = ? where id = ?").run(u.archived ? now() : null, id);
  if (u.lastLesson !== undefined) d.prepare("update course set last_lesson = ?, last_opened_at = ? where id = ?").run(u.lastLesson, now(), id);
  return { ok: true };
});

export const DELETE = route<{ id: string }>((_req, { id }) => {
  getDb().prepare("delete from course where id = ?").run(id);
  return { ok: true };
});
