/** Settings → Test: one small real call to each service, so a wrong address, key or model is found before a course is started. */
import { z } from "zod";
import { testModel } from "@/engine/gateway";
import { searchVideos, resolveVideoSource, ytDlpRunner, ytDlpStatus } from "@/engine/videos";
import { webSearch, webSearchReady, WebSearchError } from "@/engine/web-search";
import { body, route } from "@/server/http";
import { fastModelConfig, modelConfig, videoSettings, webDeps } from "@/server/settings";

const testSchema = z.object({ kind: z.enum(["model", "fastModel", "web", "videos"]) });

export const POST = route(async (req) => {
  const { kind } = await body(req, testSchema);
  if (kind === "model" || kind === "fastModel") return testModel(kind === "model" ? modelConfig() : fastModelConfig());
  const started = Date.now();
  if (kind === "web") {
    const deps = webDeps();
    if (!webSearchReady(deps)) return { ok: false, latencyMs: 0, error: deps.provider === "searxng" ? "Enter your SearXNG server's address." : "Choose a provider and enter its API key." };
    try {
      const results = await webSearch(deps, "Ohm's law resistor current voltage", { max: 3, cache: false });
      return { ok: results.length > 0, latencyMs: Date.now() - started, results: results.map((r) => ({ title: r.title, url: r.url })), ...(results.length ? {} : { error: "The provider answered but found nothing." }) };
    } catch (e) {
      return { ok: false, latencyMs: Date.now() - started, error: e instanceof WebSearchError ? e.message : "The search provider couldn't be reached." };
    }
  }
  const v = videoSettings();
  const ytDlp = ytDlpRunner(v.ytDlpPath || "yt-dlp");
  const status = v.source === "api" || v.source === "off" ? { version: null, error: null } : await ytDlpStatus(ytDlp);
  const source = resolveVideoSource(v.source, !!v.key, !!status.version);
  if (!source) return { ok: false, latencyMs: 0, error: v.source === "off" ? "Videos are turned off." : v.source === "api" ? "Enter a YouTube Data API key." : `No video source: add a YouTube Data API key, or install yt-dlp${status.error ? ` (${status.error})` : ""}.` };
  try {
    const cache = { get: () => null, set: () => undefined };
    const videos = await searchVideos({ cache, source, key: v.key, apiUrl: "https://www.googleapis.com/youtube/v3", ytDlp: { run: ytDlp, cookies: null, proxy: null } }, "Ohm's law explained", 3);
    return { ok: videos.length > 0, latencyMs: Date.now() - started, source, results: videos.map((x) => ({ title: x.title, url: `https://www.youtube.com/watch?v=${x.videoId}` })), ...(videos.length ? {} : { error: "YouTube answered but found nothing." }) };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, source, error: e instanceof Error ? e.message : String(e) };
  }
});
