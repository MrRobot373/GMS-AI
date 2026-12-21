import { HttpError, ordinalOf, route } from "@/server/http";
import { runner } from "@/server/runner";

/** Write a new version of a lesson; the one shown stays until the new one is ready, and every version is kept. */
export const POST = route<{ id: string; n: string }>((_req, { id, n }) => {
  if (!runner().regenerate(id, ordinalOf(n))) throw new HttpError(409, "A new version is being written already, or the lesson isn't written yet.");
  return { ok: true };
});
