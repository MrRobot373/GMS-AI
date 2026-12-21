import { getDb } from "@/server/db";
import { HttpError, route } from "@/server/http";
import { runner } from "@/server/runner";

/** Design the outline again after it failed. */
export const POST = route<{ id: string }>((_req, { id }) => {
  const c = getDb().prepare("select status from course where id = ?").get(id) as { status: string } | undefined;
  if (!c) throw new HttpError(404, "Course not found.");
  if (c.status !== "failed") throw new HttpError(409, "This course isn't waiting to be tried again.");
  runner().retryOutline(id);
  return { ok: true };
});
