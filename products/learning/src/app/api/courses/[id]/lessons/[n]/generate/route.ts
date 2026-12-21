import { ordinalOf, route } from "@/server/http";
import { runner } from "@/server/runner";

/** Write a lesson that's waiting, or try a failed one again. */
export const POST = route<{ id: string; n: string }>((_req, { id, n }) => {
  runner().lesson(id, ordinalOf(n));
  return { ok: true };
});
