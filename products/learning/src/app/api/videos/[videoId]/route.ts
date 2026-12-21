import { z } from "zod";
import { VIDEO_RATINGS, VIDEO_REASONS } from "@/engine/schemas";
import { isVideoId } from "@/engine/videos";
import { getDb, now } from "@/server/db";
import { body, HttpError, route } from "@/server/http";

const ratingSchema = z.object({
  rating: z.enum(VIDEO_RATINGS).nullable().optional(),
  reason: z.enum(VIDEO_REASONS).nullable().optional(),
  /** Hidden: never offered again, and taken out of the lessons that show it. */
  hidden: z.boolean().optional(),
  title: z.string().max(300).optional(),
  channel: z.string().max(200).optional(),
});

export const PUT = route<{ videoId: string }>(async (req, { videoId }) => {
  if (!isVideoId(videoId)) throw new HttpError(404, "Video not found.");
  const u = await body(req, ratingSchema);
  const d = getDb();
  d.prepare("insert into video_rating (video_id, updated_at) values (?, ?) on conflict (video_id) do nothing").run(videoId, now());
  if (u.rating !== undefined) d.prepare("update video_rating set rating = ?, reason = ?, updated_at = ? where video_id = ?").run(u.rating, u.rating === "down" ? (u.reason ?? null) : null, now(), videoId);
  if (u.hidden !== undefined) d.prepare("update video_rating set hidden = ?, updated_at = ? where video_id = ?").run(u.hidden ? 1 : 0, now(), videoId);
  if (u.title) d.prepare("update video_rating set title = ?, channel = ? where video_id = ?").run(u.title, u.channel ?? null, videoId);
  return { ok: true };
});
