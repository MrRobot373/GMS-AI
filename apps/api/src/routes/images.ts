/** The app's own copies of pictures from the web, shown in lessons and chat answers (services/web-images.ts). */
import type { FastifyInstance } from "fastify";
import { requireUser, type AppContext } from "../context";
import { notFound } from "../errors";
import { StorageNotFound } from "../services/storage";
import { readPicture } from "../services/web-images";

export async function imageRoutes(app: FastifyInstance, ctx: AppContext) {
  // Public pictures, not anyone's data: any signed-in person may load one.
  app.get<{ Params: { id: string } }>("/api/images/:id", async (req, reply) => {
    await requireUser(ctx, req);
    const data = await readPicture(ctx.db, ctx.storage, req.params.id).catch((e) => {
      if (e instanceof StorageNotFound) return null;
      throw e;
    });
    if (!data) throw notFound("That picture isn't here any more.");
    return reply
      .type("image/webp")
      .header("cache-control", "private, max-age=604800, immutable")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .send(data);
  });
}
