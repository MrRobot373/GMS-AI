/**
 * The shapes a course is made of: its outline, its lessons, the key facts it's held to, its latest developments and
 * its videos. Stored as JSON in the database (server/db.ts); validated on the way in (engine/schemas.ts).
 */
import type { CourseLevel, WebProvider } from "./schemas";

export interface CourseOutline {
  title: string;
  description: string;
  level: CourseLevel;
  prerequisites: string[];
  modules: { title: string; summary: string; lessons: { title: string; summary: string }[] }[];
}

export interface LessonEquation {
  name: string;
  /** The equation as plain text or LaTeX. */
  expression: string;
  latex?: string;
  symbols: { symbol: string; meaning: string; unit: string }[];
  /** When it applies: "ideal buck converter in continuous-conduction mode", never universal. */
  validity: string;
}

export interface LessonContent {
  title: string;
  objectives: string[];
  prerequisites: string[];
  theory: string;
  explanation: string;
  equations: LessonEquation[];
  workedExample: { problem: string; given: string[]; steps: string[]; answer: string };
  /** Figures: what to look at and where a real one is published; never a made-up figure. */
  diagrams: { title: string; description: string; reference: string }[];
  commonMistakes: string[];
  /** Search phrases for videos (the model may not write URLs). */
  videoQueries: string[];
  references: { title: string; author?: string; kind: string; note?: string }[];
  takeaways: string[];
  /** Multiple-choice questions (answer: the right option's index), marked in the browser. */
  quiz: { question: string; options: string[]; answer: number; why: string }[];
  /** Practice problems, each with a hint and the full solution. */
  exercises: { problem: string; hint: string; solution: string }[];
}

/** Where a lesson being written is: shown live on the lesson page. */
export type LessonStage = "researching" | "writing" | "videos";

/** The web pages a lesson was written from (its "Sources"). Links come only from the search provider, never the model. */
export interface LessonSources {
  /** null when no web search is set up: the lesson was written from the model's own knowledge, and says so. */
  provider: WebProvider | null;
  queries: string[];
  sources: { n: number; title: string; url: string }[];
  /** Why there are none (the search failed, nothing relevant came back). */
  note: string | null;
}

/**
 * A course's key facts: what reliable sources say about the topic, found once before the outline, so the outline and
 * every lesson agree with them and teach none of the misconceptions.
 */
export interface CourseFacts {
  facts: { fact: string; sources: number[] }[];
  /** Ideas people often get wrong about the topic, with what the sources say instead. */
  misconceptions: { wrong: string; right: string; sources: number[] }[];
  sources: { n: number; title: string; url: string }[];
  queries: string[];
  provider: WebProvider | null;
  generatedAt: string;
}

/** One development in a course's "Latest developments", from the sources it cites. */
export interface LatestPoint {
  headline: string;
  detail: string;
  /** When it happened or was published, as a source gives it; absent when none says. */
  date?: string | null;
  /** Numbers of the sources (CourseLatest.sources) it comes from: at least one. */
  sources: number[];
}

/** What's new in a course's field, from pages of about the past year. */
export interface CourseLatest {
  /** "generating" keeps the earlier points (if any) on show until the new ones are ready. */
  status: "generating" | "ready" | "failed";
  startedAt: string;
  generatedAt?: string | null;
  /** Why the last try failed, or why there are no points. */
  error?: string | null;
  provider?: WebProvider | null;
  queries?: string[];
  points: LatestPoint[];
  /** The pages read, numbered as the points cite them. */
  sources: { n: number; title: string; url: string; published?: string | null }[];
}

export interface LessonVideo {
  videoId: string;
  title: string;
  channel: string;
  publishedAt?: string;
  durationSeconds?: number | null;
  thumbnail?: string;
  query?: string;
  /** Why the picker chose it, in a line (absent when videos were kept in search order). */
  why?: string;
}
