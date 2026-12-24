/**
 * Live picture search: the real Wikimedia Commons, and a real SearXNG when there is one, checked as lessons and chat use
 * them (services/web-images.ts). No model is called. Skipped unless asked for:
 *   LIVE_PICTURES=1   run it
 *   WEB_SEARCH_URL    SearXNG's address, to check its picture search too (optional)
 * In apps/api: LIVE_PICTURES=1 npx vitest run test/live-pictures.test.ts
 */
import { describe, expect, it } from "vitest";
import { fetchPicture, searchCommons, searchProviderImages, type FoundImage } from "../src/services/web-images";
import type { WebSearchDeps } from "../src/services/web-search";

const d = process.env.LIVE_PICTURES ? describe : describe.skip;
const searx = process.env.WEB_SEARCH_URL;
const deps: WebSearchDeps = { provider: searx ? "searxng" : null, url: searx ?? null, key: null };
const QUERIES = ["class inheritance UML diagram", "induction motor cutaway"];

d("live picture search", () => {
  const usable = async (found: FoundImage[]) => {
    const got = (await Promise.all(found.slice(0, 6).map((f) => fetchPicture(deps, f)))).filter((p) => p !== null);
    for (const p of got) console.log(`  ${p.width}x${p.height}  ${p.found.title}  ${p.found.licence ?? ""}  ${p.found.pageUrl}`);
    return got.length;
  };
  for (const q of QUERIES) {
    it(`Wikimedia Commons: ${q}`, { timeout: 60_000 }, async () => {
      const found = await searchCommons(deps, q);
      expect(found.length).toBeGreaterThan(0);
      expect(found.some((f) => f.licence)).toBe(true);
      expect(await usable(found)).toBeGreaterThan(0);
    });
    it.skipIf(!searx)(`SearXNG: ${q}`, { timeout: 60_000 }, async () => {
      expect(await usable(await searchProviderImages(deps, q))).toBeGreaterThan(0);
    });
  }
});
