import { HttpError, ordinalOf, route } from "@/server/http";
import { getLesson } from "@/server/queries";

export const GET = route<{ id: string; n: string }>((req, { id, n }) => {
  const v = new URL(req.url).searchParams.get("version");
  const l = getLesson(id, ordinalOf(n), v ? Number(v) : undefined);
  if (!l) throw new HttpError(404, "Lesson not found.");
  return l;
});
