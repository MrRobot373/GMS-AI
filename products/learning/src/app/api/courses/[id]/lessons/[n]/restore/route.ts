import { z } from "zod";
import { body, HttpError, ordinalOf, route } from "@/server/http";
import { runner } from "@/server/runner";

/** Show an earlier version again. */
export const POST = route<{ id: string; n: string }>(async (req, { id, n }) => {
  const { version } = await body(req, z.object({ version: z.number().int().min(1) }));
  if (!runner().restore(id, ordinalOf(n), version)) throw new HttpError(404, "That version isn't there, or wasn't written.");
  return { ok: true };
});
