/**
 * What the model must return, checked before anything is stored: the course outline, a lesson, the video picks. A reply
 * that doesn't fit is fed back to the model once with what was wrong (engine/generate.ts); links a model writes are
 * stripped everywhere, since only the search providers' and YouTube's own links are trusted.
 */
import { z } from "zod";

/** "full": from first principles to advanced, in one course. */
export const COURSE_LEVELS = ["basic", "intermediate", "advanced", "full"] as const;
export type CourseLevel = (typeof COURSE_LEVELS)[number];

/** Web search providers. SearXNG is a server of your own (no key); the others are paid services that need one. */
export const WEB_PROVIDERS = ["searxng", "tavily", "brave", "serper", "ollama"] as const;
export type WebProvider = (typeof WEB_PROVIDERS)[number];

export const VIDEO_RATINGS = ["up", "ok", "down"] as const;
export type VideoRating = (typeof VIDEO_RATINGS)[number];
/** Why a video wasn't helpful (optional, after Not helpful). */
export const VIDEO_REASONS = ["off_topic", "poor_quality", "wrong_language", "too_long", "too_short", "broken", "other"] as const;
export type VideoReason = (typeof VIDEO_REASONS)[number];

/** Rough token estimate when a provider does not report usage (about 4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Web links the model wrote: never trusted, never stored (videos come from YouTube's own search). Markdown
 * links keep their text; schemes (http, https, ftp, mailto), protocol-relative //host links, www. and
 * bare domains with a path (ti.com/lit/…) are removed.
 */
const URL_RE = /<?\b(?:(?:https?|ftp):\/\/|mailto:|www\.)[^\s<>]*[^\s<>.,;:!?)]>?|(?<![\w:/])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s)]*|\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\/[^\s)]*/gi;
/** Links in code: only those with a scheme (a bare "a.b/c" in code is arithmetic or a path, not a link). */
const CODE_URL_RE = /\b(?:(?:https?|ftp):\/\/|www\.)[^\s"'`<>)]*/gi;
const proseWithoutUrls = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(URL_RE, "")
    // What a removed link leaves: "text (see )" or "text ()", after a space. A call written in a sentence, super() or
    // len(), has no space before its brackets and stays.
    .replace(/(^|\s)\(\s*(?:see|see also|at|on|via|from)?\s*\)/gi, "$1")
    .replace(/[ \t]{2,}/g, " ");
/**
 * Code blocks (```…```) and inline `code` keep their spacing, brackets and empty parentheses: only
 * links with a scheme are taken out of them. The prose around them loses every link.
 */
export const stripUrls = (raw: string) => {
  // A model that wrote "\n" as text, in a reply with no real line breaks, meant line breaks.
  const s = !raw.includes("\n") && /\\n.*\\n/s.test(raw) ? raw.replace(/\\r\\n|\\n/g, "\n") : raw;
  return s
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/)
    .map((part, i) => (i % 2 ? part.replace(CODE_URL_RE, "") : proseWithoutUrls(part)))
    .join("")
    .trim();
};

const text = (max: number, min = 1) => z.string().transform(stripUrls).pipe(z.string().min(min).max(max));
const list = (item: z.ZodType<string>, min: number, max: number) => z.array(item).min(min).max(max);

export const outlineSchema = z.object({
  title: text(200),
  description: text(1200),
  prerequisites: list(text(300), 0, 12),
  modules: z
    .array(
      z.object({
        title: text(200),
        summary: text(800),
        lessons: z.array(z.object({ title: text(200), summary: text(600) })).min(1).max(8),
      }),
    )
    .min(1)
    .max(10)
    .refine((m) => m.reduce((n, x) => n + x.lessons.length, 0) <= 40, "At most 40 lessons in a course"),
});
export type OutlineOutput = z.infer<typeof outlineSchema>;

export const lessonSchema = z.object({
  title: text(200),
  objectives: list(text(400), 1, 12),
  prerequisites: list(text(400), 0, 12),
  theory: text(20000, 20),
  explanation: text(40000, 40),
  equations: z
    .array(
      z.object({
        name: text(200),
        expression: text(1000),
        latex: z.string().max(2000).optional(),
        symbols: z.array(z.object({ symbol: text(60), meaning: text(300), unit: z.string().max(60).transform(stripUrls) })).max(30),
        // Every formula says when it holds: "ideal buck, continuous-conduction mode", not universal.
        validity: text(600, 8),
      }),
    )
    .max(20),
  workedExample: z.object({
    problem: text(6000, 10),
    given: list(text(600), 0, 30),
    steps: list(text(4000), 1, 40),
    answer: text(3000),
  }),
  diagrams: z.array(z.object({ title: text(200), description: text(2000), reference: text(600) })).max(8),
  commonMistakes: list(text(1000), 1, 15),
  videoQueries: list(text(120), 0, 5),
  references: z
    .array(z.object({ title: text(400), author: z.string().max(300).transform(stripUrls).optional(), kind: text(60), note: z.string().max(600).transform(stripUrls).optional() }))
    .max(12),
  takeaways: list(text(600), 1, 12),
  /** Multiple-choice questions, marked in the browser: `answer` is the index of the right option. Lessons written before quizzes have none. */
  quiz: z
    .array(
      z
        .object({ question: text(1000), options: list(text(400), 2, 6), answer: z.number().int().min(0), why: text(1500) })
        .refine((q) => q.answer < q.options.length, "answer must be the index of one of the options"),
    )
    .max(12)
    .default([]),
  /** Practice problems for the learner to work, each with a hint and the full solution. */
  exercises: z.array(z.object({ problem: text(4000, 10), hint: z.string().max(1000).transform(stripUrls).default(""), solution: text(12000, 10) })).max(8).default([]),
});
export type LessonOutput = z.infer<typeof lessonSchema>;

const upTo = <T extends z.ZodType>(item: T, max: number) => z.array(item).default([]).transform((a) => a.slice(0, max));

/**
 * The video picker's choice among numbered search results, best first. An index that isn't a
 * whole number becomes NaN and is ignored with the ones that match no candidate (the server keeps
 * only real ones); `why` is one short line, links stripped.
 */
export const videoPicksSchema = z.object({
  picks: upTo(
    z.object({
      index: z.unknown().optional().transform((v) => (typeof v === "number" ? v : typeof v === "string" && /^\s*\d+\s*$/.test(v) ? Number(v) : Number.NaN)),
      why: z.unknown().optional().transform((v) => (typeof v === "string" ? stripUrls(v.slice(0, 2000)).replace(/\s+/g, " ").slice(0, 200).trim() : "")),
    }),
    30,
  ),
});
export type VideoPicksOutput = z.infer<typeof videoPicksSchema>;

/**
 * The JSON object in a model's reply: a fenced block or the outermost braces. Returns null when
 * there's no parseable object.
 */
export function extractJson(reply: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply);
  const candidates = [fenced?.[1], reply];
  for (const c of candidates) {
    if (!c) continue;
    const start = c.indexOf("{");
    const end = c.lastIndexOf("}");
    if (start < 0 || end <= start) continue;
    try {
      return JSON.parse(c.slice(start, end + 1));
    } catch {
      // Common slips: trailing commas.
      try {
        return JSON.parse(c.slice(start, end + 1).replace(/,\s*([}\]])/g, "$1"));
      } catch {
        /* try the next candidate */
      }
    }
  }
  // No object: a bare list (small models often answer ["a", "b"] when asked for {"key": [...]}).
  for (const c of candidates) {
    if (!c) continue;
    const start = c.indexOf("[");
    const end = c.lastIndexOf("]");
    if (start < 0 || end <= start) continue;
    try {
      const v: unknown = JSON.parse(c.slice(start, end + 1));
      if (Array.isArray(v)) return v;
    } catch {
      /* try the next candidate */
    }
  }
  return null;
}

/** Parse and validate model output; the error says what was wrong (fed back on a retry). */
export function parseModelJson<T extends z.ZodType>(schema: T, reply: string): { ok: true; value: z.infer<T> } | { ok: false; error: string } {
  const json = extractJson(reply);
  if (json === null) return { ok: false, error: "The reply wasn't a JSON object." };
  const r = schema.safeParse(json);
  if (r.success) return { ok: true, value: r.data };
  const issues = r.error.issues.slice(0, 6).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
  return { ok: false, error: issues.join("; ") };
}
