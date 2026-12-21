/**
 * Finding the pages a lesson, the key facts or the latest developments are written from: several searches, each one's
 * best results in turn (one per link), ranked so pages about the subject come first, and the best of them read.
 */
import { readPages, webSearch, type WebResult, type WebSearchDeps } from "./web-search";

const RESULTS_PER_QUERY = 5;
const SOURCES_MAX = 6;
const PAGES_READ = 4;
const PAGE_CHARS = 3000;

/**
 * Searches each query, keeps the best `keep` (each query's first result, then each one's second…), one per link, and
 * reads up to `read` pages that came without text. Throws only when every search failed.
 */
export async function searchSources(
  deps: WebSearchDeps,
  queries: string[],
  opts: {
    perQuery?: number;
    keep?: number;
    read?: number;
    maxChars?: number;
    /** Only pages from about the past year. */
    recent?: boolean;
    /** A score per result: higher ones are kept first (ties keep the searches' order); none keeps that order. */
    rank?: (r: WebResult) => number;
    /** Results ranked below this are left out, as long as at least 3 others remain. */
    minRank?: number;
    /** Results never kept, however few remain (a site's home page, for a lesson). */
    exclude?: (r: WebResult) => boolean;
  } = {},
): Promise<WebResult[]> {
  const { perQuery = RESULTS_PER_QUERY, keep = SOURCES_MAX, read = PAGES_READ, maxChars = PAGE_CHARS } = opts;
  const settled = await Promise.allSettled(queries.map((q) => webSearch(deps, q, { max: perQuery, maxChars, ...(opts.recent ? { recent: true } : {}) })));
  const lists = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  if (!lists.length && settled.length) throw (settled[0] as PromiseRejectedResult).reason;
  const seen = new Set<string>();
  const all: WebResult[] = [];
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const r = l[i];
      const key = r?.url.replace(/\/$/, "");
      if (!r || !key || seen.has(key)) continue;
      seen.add(key);
      all.push(r);
    }
  }
  const rank = opts.rank;
  const pool = opts.exclude ? all.filter((r) => !opts.exclude!(r)) : all;
  const scored = rank ? pool.map((r, i) => ({ r, i, s: rank(r) })).sort((a, b) => b.s - a.s || a.i - b.i) : pool.map((r, i) => ({ r, i, s: 0 }));
  const good = opts.minRank === undefined ? scored : scored.filter((x) => x.s >= opts.minRank!);
  const ordered = (good.length >= 3 ? good : scored).map((x) => x.r);
  return readPages(deps, ordered.slice(0, keep), { max: read, maxChars });
}

export const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

/**
 * Text a web page shaped can't open or close a block of the prompt: a tag that names one of them loses its "<"
 * ("</sources>" becomes "‹/sources>"). It runs on decoded text, so a page's "&lt;/sources&gt;" is caught too; "5 < 6"
 * and other text keep their "<".
 */
export const asData = (s: string) => s.replace(/<(?=\s*\/?\s*(?:sources?|lesson|reference[\s_-]*lookups?|key[\s_-]*facts|brief)\b)/gi, "‹");
