import { HttpError, route } from "@/server/http";
import { runner } from "@/server/runner";

/** Find what's new in the course's field (again). */
export const POST = route<{ id: string }>((_req, { id }) => {
  if (!runner().latest(id)) throw new HttpError(409, "The course's outline isn't ready yet.");
  return { ok: true };
});
