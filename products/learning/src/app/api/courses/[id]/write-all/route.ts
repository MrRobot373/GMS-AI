import { route } from "@/server/http";
import { runner } from "@/server/runner";

/** Write every lesson not written yet, one after another. */
export const POST = route<{ id: string }>((_req, { id }) => ({ queued: runner().writeAll(id) }));
