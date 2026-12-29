/** GEM AI Learning: types and queries (apps/api/src/routes/learning.ts). */
import { useQuery } from "@tanstack/react-query";
import type { CourseLevel, PictureLayout, VideoRating, VideoReason } from "@aatmiq/shared";
import type { ShownImage } from "@/components/picture";
import { get } from "./api";
import { msg } from "@/i18n";

export type CourseStatus = "generating" | "ready" | "failed";
export type LessonStatus = "pending" | "generating" | "ready" | "failed";

export interface CourseSummary {
  id: string;
  title: string;
  topic: string;
  level: CourseLevel;
  tags: string[];
  status: CourseStatus;
  error: string | null;
  lastLesson: number | null;
  lastOpenedAt: string | null;
  archivedAt: string | null;
  createdAt: string;
  lessons: number;
  ready: number;
  completed: number;
  bookmarks: number;
  review: CourseReview | null;
  sharedAt: string | null;
}

/** Expert review before a course is shared with the workspace. */
export interface CourseReview {
  status: "submitted" | "approved" | "changes";
  submittedAt: string;
  reviewerName?: string | null;
  reviewedAt?: string | null;
  note?: string | null;
}

/** A course on the Team page: shared with the workspace, or waiting for this reviewer. */
export interface TeamCourse {
  id: string;
  title: string;
  topic: string;
  level: CourseLevel;
  tags: string[];
  review: CourseReview | null;
  sharedAt: string | null;
  author: string | null;
  lessons: number;
  completed: number;
  reports: number;
}

export interface LessonRow {
  id: string;
  ordinal: number;
  title: string;
  status: LessonStatus;
  version: number;
  summary?: string;
  completedAt: string | null;
  bookmarkedAt: string | null;
  /** Error reports not yet looked at by a check. */
  reports?: number;
}

/** How this person sees a course: theirs, theirs to review, or one shared with them. */
export type CourseRole = "owner" | "reviewer" | "learner";

export interface CourseDetail {
  id: string;
  workspaceId: string;
  title: string;
  topic: string;
  level: CourseLevel;
  description: string | null;
  tags: string[];
  status: CourseStatus;
  error: string | null;
  lastLesson: number | null;
  archivedAt: string | null;
  outline: { prerequisites: string[] } | null;
  modules: { title: string; summary: string; lessons: LessonRow[] }[];
  lessons: LessonRow[];
  /** What's new in the course's field; null until first asked for. */
  latest: CourseLatest | null;
  /** What the learner asked the course to include; null when they didn't say. */
  brief: string | null;
  lessonCount: number | null;
  /** Key facts researched before the outline; null when there was no research. */
  facts: CourseFacts | null;
  review: CourseReview | null;
  sharedAt: string | null;
  role: CourseRole;
  author: string | null;
  canReview: boolean;
}

/** Key facts (apps/api/src/services/learning-facts.ts). Links come from the search provider, never from a model. */
export interface CourseFacts {
  facts: { fact: string; sources: number[] }[];
  misconceptions: { wrong: string; right: string; sources: number[] }[];
  sources: { n: number; title: string; url: string }[];
  generatedAt: string;
}

/** Latest developments (apps/api/src/services/learning-latest.ts). Links come from the search provider, never from a model. */
export interface CourseLatest {
  /** "generating" keeps the earlier points on show until the new ones are ready. */
  status: "generating" | "ready" | "failed";
  startedAt: string;
  generatedAt?: string | null;
  error?: string | null;
  provider?: LessonVerification["provider"];
  queries?: string[];
  points: { headline: string; detail: string; date?: string | null; sources: number[] }[];
  sources: { n: number; title: string; url: string; published?: string | null }[];
}

export interface LessonContent {
  title: string;
  objectives: string[];
  prerequisites: string[];
  theory: string;
  explanation: string;
  equations: { name: string; expression: string; latex?: string; symbols: { symbol: string; meaning: string; unit: string }[]; validity: string }[];
  workedExample: { problem: string; given: string[]; steps: string[]; answer: string };
  diagrams: { title: string; description: string; reference: string }[];
  commonMistakes: string[];
  videoQueries: string[];
  references: { title: string; author?: string; kind: string; note?: string }[];
  takeaways: string[];
  /** Absent in lessons written before quizzes. */
  quiz?: { question: string; options: string[]; answer: number; why: string }[];
  exercises?: { problem: string; hint: string; solution: string }[];
}

export interface VideoCounts {
  up: number;
  ok: number;
  down: number;
}

export interface LessonVideo {
  videoId: string;
  title: string;
  channel: string;
  durationSeconds?: number | null;
  thumbnail?: string;
  /** Why the picker chose it (absent when videos are in search order). */
  why?: string;
  /** This person's rating, and the organization's counts. */
  myRating: VideoRating | null;
  myReason: VideoReason | null;
  counts: VideoCounts;
}

export interface LessonImage extends ShownImage {
  /** The heading it's under (null: the part's opening). */
  part: "theory" | "explanation";
  heading: string | null;
  /** Absent in lessons whose pictures were all shown large. */
  layout?: PictureLayout;
  group?: string;
}

/** Why a lesson has no pictures. */
export const PICTURE_NOTES = {
  none_found: msg("No picture good enough was found for this lesson."),
  not_needed: msg("Nothing in this lesson seemed clearer as a picture."),
  search_failed: msg("The picture search was busy or couldn't be reached. Try again in a few minutes."),
  model_failed: msg("The model that checks pictures didn't give an answer in time. Try again."),
  failed: msg("The picture search didn't work this time."),
  quota: msg("Your token allowance ran out before pictures were found."),
} as const;

/** What's happening while a lesson is written (or checked). */
export type LessonStage = "queued" | "researching" | "writing" | "checking" | "videos";

export type LessonPart = "objectives" | "theory" | "explanation" | "equation" | "workedExample" | "diagram" | "mistake" | "reference" | "takeaway" | "quiz" | "exercise" | "other";

export interface LessonIssue {
  part: LessonPart;
  problem: string;
  fix: string;
  severity: "high" | "medium" | "low";
  /** Numbers of the sources that show it. */
  sources: number[];
  /** Still wrong after the check (a calculation that doesn't come out). */
  open?: boolean;
}

/** How a lesson was researched and checked (apps/api/src/services/learning-check.ts). */
export interface LessonVerification {
  status: "checked" | "corrected" | "not_checked";
  reason?: string | null;
  /** The checking model's name. */
  model: string | null;
  checkedAt: string;
  provider: "searxng" | "ollama" | "brave" | "tavily" | "serper" | null;
  queries?: string[];
  researchNote?: string | null;
  /** Checked later ("Check this lesson"): the lesson wasn't written from these sources. */
  rechecked?: boolean;
  /** Links come from the search provider, never from a model. */
  sources: { n: number; title: string; url: string }[];
  issues: LessonIssue[];
  calc: { label: string; expression: string; claimed: number; computed: number | null; ok: boolean | null }[];
  /** What was tried, not only read; null `ok`: it couldn't be run on this server. */
  proof?: { code: { label: string; ok: boolean | null }[]; quiz: { asked: number; agreed: number } | null; problems: number };
}

export interface LessonDetail {
  id: string;
  ordinal: number;
  version: number;
  current: boolean;
  title: string;
  status: LessonStatus;
  stage: LessonStage | null;
  error: string | null;
  content: LessonContent | null;
  videos: LessonVideo[] | null;
  videosNote: "not_configured" | "quota" | "unavailable" | "blocked" | null;
  /** Pictures from the web, found after the lesson is written; null: never looked for. */
  images: { status: "finding" | "ready"; note: keyof typeof PICTURE_NOTES | null; items: LessonImage[] } | null;
  /** Pictures are on and this is the person's course: "Find pictures" is offered. */
  canPicture: boolean;
  verification: LessonVerification | null;
  /** `error`: why a version that wasn't made failed (a check that didn't finish, say). */
  versions: { version: number; status: LessonStatus; current: boolean; stage: LessonStage | null; error: string | null; createdAt: string }[];
  state: { completedAt: string | null; bookmarkedAt: string | null; note: string | null; quizBest: number | null; quizTotal: number | null } | null;
  total: number;
  courseTitle: string;
  /** The organization checks lessons and this is the person's course: "Check this lesson" is offered. */
  canCheck: boolean;
  role: CourseRole;
  /** "Report an error": all of them for the owner and a reviewer, a learner's own for a learner. */
  reports: { id: string; text: string; createdAt: string; resolvedAt: string | null; by: string | null; mine: boolean }[];
}

export function useTeamCourses(workspaceId: string) {
  return useQuery({
    queryKey: ["team-courses", workspaceId],
    queryFn: () => get<{ shared: TeamCourse[]; toReview: TeamCourse[] }>(`/api/learning/team?workspaceId=${encodeURIComponent(workspaceId)}`),
    enabled: !!workspaceId,
  });
}

export function useCourses(workspaceId: string, opts: { q?: string; tag?: string; archived?: boolean } = {}) {
  const params = new URLSearchParams({ workspaceId });
  if (opts.q) params.set("q", opts.q);
  if (opts.tag) params.set("tag", opts.tag);
  if (opts.archived) params.set("archived", "1");
  return useQuery({
    queryKey: ["courses", workspaceId, opts.q ?? "", opts.tag ?? "", !!opts.archived],
    queryFn: () => get<CourseSummary[]>(`/api/learning/courses?${params}`),
    enabled: !!workspaceId,
    // Courses being written are polled until they're ready.
    refetchInterval: (q) => (q.state.data?.some((c) => c.status === "generating") ? 2000 : false),
  });
}

export function useCourse(id: string) {
  return useQuery({
    queryKey: ["course", id],
    queryFn: () => get<CourseDetail>(`/api/learning/courses/${id}`),
    refetchInterval: (q) =>
      q.state.data && (q.state.data.status === "generating" || q.state.data.latest?.status === "generating" || q.state.data.lessons.some((l) => l.status === "generating")) ? 2000 : false,
  });
}

export function useLesson(courseId: string, ordinal: number | null, version?: number | null) {
  return useQuery({
    queryKey: ["lesson", courseId, ordinal, version ?? null],
    queryFn: () => get<LessonDetail>(`/api/learning/courses/${courseId}/lessons/${ordinal}${version ? `?version=${version}` : ""}`),
    enabled: ordinal !== null,
    refetchInterval: (q) => (q.state.data?.status === "generating" || q.state.data?.images?.status === "finding" || q.state.data?.stage === "checking" || q.state.data?.versions.some((v) => v.status === "generating") ? 2000 : false),
  });
}

export const LEVEL_NAMES = { basic: msg("Basic"), intermediate: msg("Intermediate"), advanced: msg("Advanced"), full: msg("Beginner to advanced") } as const;

export const STAGE_TEXT: Record<LessonStage, string> = {
  queued: msg("Waiting for its turn…"),
  researching: msg("Finding sources…"),
  writing: msg("Writing…"),
  checking: msg("Checking…"),
  videos: msg("Finding videos…"),
};

export const PART_NAMES: Record<LessonPart, string> = {
  objectives: msg("Objectives"),
  theory: msg("Theory"),
  explanation: msg("Explanation"),
  equation: msg("Equation"),
  workedExample: msg("Worked example"),
  diagram: msg("Diagram"),
  mistake: msg("Common mistake"),
  reference: msg("Reference"),
  takeaway: msg("Takeaway"),
  quiz: msg("Quiz"),
  exercise: msg("Exercise"),
  other: msg("Other"),
};

export const SEVERITY_NAMES = { high: msg("High"), medium: msg("Medium"), low: msg("Low") } as const;

/** The reasons offered after Not helpful (the API takes a few more). */
export const VIDEO_REASONS: { value: VideoReason; label: string }[] = [
  { value: "off_topic", label: msg("Off topic") },
  { value: "poor_quality", label: msg("Poor quality") },
  { value: "wrong_language", label: msg("Wrong language") },
  { value: "too_long", label: msg("Too long") },
  { value: "other", label: msg("Other") },
];

export const REASON_NAMES: Record<VideoReason, string> = {
  off_topic: msg("Off topic"),
  poor_quality: msg("Poor quality"),
  wrong_language: msg("Wrong language"),
  too_long: msg("Too long"),
  too_short: msg("Too short"),
  broken: msg("Doesn't play"),
  other: msg("Other"),
};

/** The search providers, named as in Admin → Settings. */
export const WEB_PROVIDER_NAMES = { searxng: msg("SearXNG (self-hosted)"), ollama: msg("Ollama web search"), brave: msg("Brave Search"), tavily: msg("Tavily"), serper: msg("Serper") } as const;
