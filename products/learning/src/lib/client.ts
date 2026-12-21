"use client";

/**
 * The pages' side of the API: small fetch helpers that turn a server's error into its message, and the queries that
 * keep a course, a lesson or the course list live while something is being written (polled every two seconds, and
 * only then).
 */
import { useQuery } from "@tanstack/react-query";
import type { VideoReason } from "@/engine/schemas";
import type { LessonStage } from "@/engine/types";
import type { CourseDetail, CourseSummary, LessonDetail } from "@/server/queries";
import type { PublicSettings } from "@/server/settings";

export type { CourseDetail, CourseSummary, LessonDetail, PublicSettings };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, { method, headers: body === undefined ? undefined : { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) throw new Error(data.error ?? `The server answered ${res.status}.`);
  return data as T;
}

export const get = <T>(path: string) => call<T>("GET", path);
export const post = <T = { ok: boolean }>(path: string, body: unknown = {}) => call<T>("POST", path, body);
export const put = <T = { ok: boolean }>(path: string, body: unknown) => call<T>("PUT", path, body);
export const patch = <T = { ok: boolean }>(path: string, body: unknown) => call<T>("PATCH", path, body);
export const del = <T = { ok: boolean }>(path: string) => call<T>("DELETE", path);

export function useCourses(opts: { q?: string; tag?: string; archived?: boolean } = {}) {
  const params = new URLSearchParams();
  if (opts.q) params.set("q", opts.q);
  if (opts.tag) params.set("tag", opts.tag);
  if (opts.archived) params.set("archived", "1");
  return useQuery({
    queryKey: ["courses", opts.q ?? "", opts.tag ?? "", !!opts.archived],
    queryFn: () => get<{ courses: CourseSummary[]; tags: string[] }>(`/api/courses?${params}`),
    refetchInterval: (q) => (q.state.data?.courses.some((c) => c.status === "generating" || c.lessons.writing > 0) ? 2000 : false),
  });
}

export function useCourse(id: string) {
  return useQuery({
    queryKey: ["course", id],
    queryFn: () => get<CourseDetail>(`/api/courses/${id}`),
    refetchInterval: (q) => (q.state.data && (q.state.data.status === "generating" || q.state.data.latest?.status === "generating" || q.state.data.lessonList.some((l) => l.status === "generating" || l.newVersion)) ? 2000 : false),
  });
}

export function useLesson(courseId: string, ordinal: number | null, version?: number | null) {
  return useQuery({
    queryKey: ["lesson", courseId, ordinal, version ?? null],
    queryFn: () => get<LessonDetail>(`/api/courses/${courseId}/lessons/${ordinal}${version ? `?version=${version}` : ""}`),
    enabled: ordinal !== null,
    refetchInterval: (q) => (q.state.data?.status === "generating" || q.state.data?.versions.some((v) => v.status === "generating") ? 2000 : false),
  });
}

export function useSettings() {
  return useQuery({ queryKey: ["settings"], queryFn: () => get<PublicSettings>("/api/settings") });
}

export const LEVEL_NAMES = { basic: "Basic", intermediate: "Intermediate", advanced: "Advanced", full: "Beginner to advanced" } as const;

export const LEVEL_HINTS = {
  basic: "New to the topic: intuition first, light maths.",
  intermediate: "Knows the fundamentals: derivations and design trade-offs.",
  advanced: "Practising engineer: full derivations, non-idealities, design limits.",
  full: "From first principles to a practising engineer's depth, in one course.",
} as const;

export const STAGE_TEXT: Record<LessonStage, string> = {
  researching: "Finding sources…",
  writing: "Writing…",
  videos: "Finding videos…",
};

/** The reasons offered after Not helpful. */
export const VIDEO_REASONS: { value: VideoReason; label: string }[] = [
  { value: "off_topic", label: "Off topic" },
  { value: "poor_quality", label: "Poor quality" },
  { value: "wrong_language", label: "Wrong language" },
  { value: "too_long", label: "Too long" },
  { value: "other", label: "Other" },
];

export const WEB_PROVIDER_NAMES = { searxng: "SearXNG (your own server)", tavily: "Tavily", brave: "Brave Search", serper: "Serper (Google results)", ollama: "Ollama web search" } as const;

export const domainOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
