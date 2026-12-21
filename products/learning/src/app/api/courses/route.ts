import { z } from "zod";
import { COURSE_LEVELS } from "@/engine/schemas";
import { body, HttpError, route } from "@/server/http";
import { allTags, listCourses } from "@/server/queries";
import { runner } from "@/server/runner";
import { publicSettings } from "@/server/settings";

export const GET = route((req) => {
  const u = new URL(req.url);
  return { courses: listCourses({ q: u.searchParams.get("q") ?? undefined, tag: u.searchParams.get("tag") ?? undefined, archived: u.searchParams.get("archived") === "1" }), tags: allTags() };
});

const createSchema = z.object({
  topic: z.string().trim().min(2, "Say what to learn in a few words.").max(300),
  level: z.enum(COURSE_LEVELS),
  brief: z.string().trim().max(3000).optional(),
  lessonCount: z.number().int().min(1).max(40).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
});

export const POST = route(async (req) => {
  const c = await body(req, createSchema);
  if (!publicSettings().ready) throw new HttpError(400, "Set up your model in Settings first.");
  return { id: runner().create(c) };
});
