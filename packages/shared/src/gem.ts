/**
 * GEM AI modules (Learning, Calculators, Knowledge): request validation, and the schemas a
 * model's course and lesson output must pass before anything is stored (docs/15-gem-ai.md).
 */
import { z } from "zod";

/** "full": from first principles to advanced, in one course. */
export const COURSE_LEVELS = ["basic", "intermediate", "advanced", "full"] as const;
export type CourseLevel = (typeof COURSE_LEVELS)[number];

/**
 * Where lesson videos come from. "auto": the YouTube Data API when a key is set, else yt-dlp (the way
 * Agent-Reach reads YouTube: a search with no key) when it's installed. "off": no videos.
 */
export const VIDEO_SOURCES = ["auto", "ytdlp", "api", "off"] as const;
export type VideoSource = (typeof VIDEO_SOURCES)[number];

/**
 * Web search for chat and lessons. SearXNG is the organization's own server (searches stay there);
 * the others are paid services that need a key and see the search words.
 */
export const WEB_PROVIDERS = ["searxng", "ollama", "brave", "tavily", "serper"] as const;
export type WebProvider = (typeof WEB_PROVIDERS)[number];
/** Providers that need an API key (SearXNG doesn't). */
export const KEYED_WEB_PROVIDERS = ["ollama", "brave", "tavily", "serper"] as const satisfies readonly WebProvider[];

export interface GemSettings {
  modules: { learning: boolean; calculators: boolean; knowledge: boolean };
  betaCalculators: boolean;
  coursesPerDay: number;
  lessonsPerDay: number;
  videoSource: VideoSource;
  /**
   * The admin's choice of web search provider, as stored ("off" when never chosen). What's in use
   * can come from WEB_SEARCH_PROVIDER too: ask webSearchDeps() in the API, not this field.
   */
  webProvider: "off" | WebProvider;
  /** The SearXNG server; null: WEB_SEARCH_URL, then Work AI's SearXNG. */
  webUrl: string | null;
  /** People may switch web search on for a chat message (when a provider is set). */
  chatWebSearch: boolean;
  /** Lessons are written from web sources, and anyone can have one checked by the Advanced model (Check this lesson). */
  lessonCheck: boolean;
  /** Each new lesson is also checked as it's written (minutes longer per lesson); off by default. */
  lessonCheckAuto: boolean;
  /** Chat AI may run Python in each chat's private folder (files, charts, Excel, Word, PowerPoint, PDF). */
  chatSandbox: boolean;
  /** Chat AI may use the person's connected apps (Admin → Work AI → Connectors), asking before anything that changes. */
  chatConnectors: boolean;
}

export const DEFAULT_GEM_SETTINGS: GemSettings = {
  modules: { learning: true, calculators: true, knowledge: true },
  // Off until each beta calculator is checked against published sources (docs/decisions.md, D54).
  betaCalculators: false,
  coursesPerDay: 10,
  lessonsPerDay: 60,
  videoSource: "auto",
  webProvider: "off",
  webUrl: null,
  chatWebSearch: true,
  lessonCheck: true,
  lessonCheckAuto: false,
  chatSandbox: true,
  chatConnectors: true,
};

const webUrl = z.url({ protocol: /^https?$/, error: "Use an http:// or https:// address" });

export const gemSettingsSchema = z.object({
  modules: z.object({ learning: z.boolean(), calculators: z.boolean(), knowledge: z.boolean() }).partial().optional(),
  betaCalculators: z.boolean().optional(),
  coursesPerDay: z.number().int().min(0).max(1000).optional(),
  lessonsPerDay: z.number().int().min(0).max(10000).optional(),
  videoSource: z.enum(VIDEO_SOURCES).optional(),
  /** A new YouTube Data API key; "" removes it, absent leaves it. */
  youtubeApiKey: z.string().trim().max(200).optional(),
  webProvider: z.enum(["off", ...WEB_PROVIDERS]).optional(),
  /** The SearXNG server; "" or null goes back to WEB_SEARCH_URL / Work AI's. */
  webUrl: webUrl.max(500).nullable().optional().or(z.literal("").transform(() => null)),
  /** A new key for the paid provider; "" removes it, absent leaves it. */
  webKey: z.string().trim().max(500).optional(),
  chatWebSearch: z.boolean().optional(),
  lessonCheck: z.boolean().optional(),
  lessonCheckAuto: z.boolean().optional(),
  chatSandbox: z.boolean().optional(),
  chatConnectors: z.boolean().optional(),
});

/** Admin → Settings → Web search → Test: what's given is tried, the rest comes from what's saved. */
export const webSearchTestSchema = z.object({
  provider: z.enum(WEB_PROVIDERS).optional(),
  url: webUrl.max(500).optional().or(z.literal("").transform(() => undefined)),
  key: z.string().trim().max(500).optional(),
});

/* ───────────── Learning: requests ───────────── */

const tag = z.string().trim().min(1).max(40);

export const courseCreateSchema = z.object({
  workspaceId: z.string().min(1),
  topic: z.string().trim().min(3, "Describe the topic in a few words.").max(400, "Describe the topic in at most 400 characters."),
  level: z.enum(COURSE_LEVELS),
  tags: z.array(tag).max(12).optional(),
  /** What the course must include, in the learner's words (contents, languages, a project…). */
  brief: z.string().trim().max(3000, "Describe what the course should include in at most 3,000 characters.").optional(),
  /** How many lessons; none: the course designer decides. */
  lessons: z.number().int().min(3, "A course has at least 3 lessons.").max(40, "A course has at most 40 lessons.").optional(),
});

export const courseUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  tags: z.array(tag).max(12).optional(),
  archived: z.boolean().optional(),
  lastLesson: z.number().int().min(0).max(1000).optional(),
});

export const lessonStateSchema = z.object({
  completed: z.boolean().optional(),
  bookmarked: z.boolean().optional(),
  note: z.string().max(4000).nullable().optional(),
});

/** How a lesson video helped: Helpful, Okay, Not helpful. */
export const VIDEO_RATINGS = ["up", "ok", "down"] as const;
export type VideoRating = (typeof VIDEO_RATINGS)[number];
/** Why a video wasn't helpful (optional, after Not helpful). */
export const VIDEO_REASONS = ["off_topic", "poor_quality", "wrong_language", "too_long", "too_short", "broken", "other"] as const;
export type VideoReason = (typeof VIDEO_REASONS)[number];

/** A person's rating of one lesson video; null takes it back. A reason goes only with "down". */
export const videoFeedbackSchema = z.object({
  rating: z.enum(VIDEO_RATINGS).nullable(),
  reason: z.enum(VIDEO_REASONS).nullable().optional(),
});

/** Admin → Settings → Lesson videos: block a video for the whole organization, or unblock it. */
export const videoBlockSchema = z.object({
  blocked: z.boolean(),
  reason: z.string().trim().max(300).optional(),
});

/* ───────────── Learning: what the model must return ───────────── */

/**
 * Web links the model wrote: never trusted, never stored (videos come from the YouTube API). Markdown
 * links keep their text; schemes (http, https, ftp, mailto), protocol-relative //host links, www. and
 * bare domains with a path (ti.com/lit/…) are removed.
 */
const URL_RE = /<?\b(?:(?:https?|ftp):\/\/|mailto:|www\.)[^\s<>]*[^\s<>.,;:!?)]>?|(?<![\w:/])\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s)]*|\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\/[^\s)]*/gi;
export const stripUrls = (s: string) =>
  s
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(URL_RE, "")
    .replace(/\(\s*(?:see|see also|at|on|via|from)?\s*\)/gi, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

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
});
export type LessonOutput = z.infer<typeof lessonSchema>;

/** The parts of a lesson a check can correct. */
export const LESSON_PARTS = ["objectives", "theory", "explanation", "equation", "workedExample", "diagram", "mistake", "reference", "takeaway", "other"] as const;
export type LessonPart = (typeof LESSON_PARTS)[number];
export const LESSON_ISSUE_SEVERITIES = ["high", "medium", "low"] as const;
export type LessonIssueSeverity = (typeof LESSON_ISSUE_SEVERITIES)[number];

/** "equations", "Worked example", "commonMistakes": the part a model meant; anything else is "other". */
const lessonPart = (v: string): LessonPart => {
  const k = v.toLowerCase().replace(/[^a-z]/g, "");
  if (k.startsWith("objective")) return "objectives";
  if (k.startsWith("prerequisite") || k.startsWith("theor")) return "theory";
  if (k.startsWith("explanation")) return "explanation";
  if (k.startsWith("equation") || k.startsWith("formula") || k === "symbols") return "equation";
  if (k.startsWith("worked") || k === "example") return "workedExample";
  if (k.startsWith("diagram") || k.startsWith("figure")) return "diagram";
  if (k.includes("mistake")) return "mistake";
  if (k.startsWith("reference")) return "reference";
  if (k.startsWith("takeaway")) return "takeaway";
  return "other";
};
const severity = (v: string): LessonIssueSeverity => {
  const k = v.toLowerCase().trim();
  return k === "high" || k === "critical" || k === "major" ? "high" : k === "low" || k === "minor" ? "low" : "medium";
};
/** At most `max` items: a long list is cut, not refused (a check's lists are extras, the lesson is what counts). */
const upTo = <T extends z.ZodType>(item: T, max: number) => z.array(item).default([]).transform((a) => a.slice(0, max));

/**
 * What the lesson checker (an Advanced-tier model) returns: what it corrected, the whole corrected
 * lesson, and the lesson's calculations as plain-number expressions, which the server works out
 * with the calculators' engine. URLs are stripped from all of it.
 */
export const lessonCheckSchema = z.object({
  issues: upTo(
    z.object({
      part: z.string().max(60).transform(lessonPart),
      problem: text(2000),
      fix: text(2000),
      severity: z.string().max(20).default("medium").transform(severity),
      /** The numbers of the sources that show it. */
      sources: upTo(z.number().int(), 10),
    }),
    40,
  ),
  /**
   * Only the parts the checker corrected, each written out whole ({"workedExample": {...}}); the rest of the
   * lesson stays as written. Applied and validated by the caller (applyLessonChanges).
   */
  changes: z.record(z.string(), z.unknown()).default({}),
  /** A whole corrected lesson, from a checker that sends one anyway: used instead of `changes`. */
  lesson: lessonSchema.optional(),
  calcChecks: upTo(
    z.object({
      label: text(200),
      expression: z.string().trim().min(1).max(500),
      claimed: z.union([z.number(), z.string().trim().regex(/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i).transform(Number)]).pipe(z.number().finite()),
    }),
    20,
  ),
});
export type LessonCheckOutput = z.infer<typeof lessonCheckSchema>;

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

/* ───────────── Calculators ───────────── */

const inputValue = z.object({
  value: z.union([z.number(), z.array(z.number()).max(100), z.null()]),
  unit: z.string().max(40).nullable().optional(),
});

export const calculatorRunSchema = z.object({
  calculatorId: z.string().min(1).max(80),
  inputs: z.record(z.string().max(40), inputValue),
  outputUnits: z.record(z.string().max(40), z.string().max(40)).optional(),
  workspaceId: z.string().optional(),
  /** Keep it in history (default yes). */
  save: z.boolean().optional(),
});

/** A keypad calculation or a tool result, re-checked on the server before it's kept. */
export const calculatorHistorySchema = z.object({
  calculatorId: z.string().min(1).max(80),
  workspaceId: z.string().optional(),
  expression: z.string().max(2000).optional(),
  angle: z.enum(["deg", "rad", "grad"]).optional(),
  vars: z.record(z.string().max(20), z.number()).optional(),
  /** For tools: what was entered and what came out (shown again, not recomputed). */
  inputs: z.record(z.string().max(40), z.unknown()).optional(),
  outputs: z.unknown().optional(),
});

/* ───────────── Knowledge ───────────── */

export const knowledgeAskSchema = z.object({
  projectId: z.string().min(1),
  question: z.string().trim().min(3, "Ask a question.").max(2000, "A question can be at most 2,000 characters. Put longer text in a project note or document."),
  includeGeneral: z.boolean().optional(),
});
