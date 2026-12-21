/**
 * What the pages read: the course list with each course's progress, a course with its outline and lessons, and one
 * lesson with its versions and your progress on it.
 */
import type { CourseLevel } from "@/engine/schemas";
import type { CourseFacts, CourseLatest, CourseOutline, LessonContent, LessonSources, LessonStage, LessonVideo } from "@/engine/types";
import { getDb, json } from "./db";
import { myRatings } from "./runner";

export interface CourseSummary {
  id: string;
  topic: string;
  title: string;
  description: string | null;
  level: CourseLevel;
  status: "generating" | "ready" | "failed";
  error: string | null;
  tags: string[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  lastOpenedAt: string | null;
  lastLesson: number | null;
  lessons: { total: number; written: number; writing: number; completed: number; failed: number };
  /** Your quiz scores across the course: the sum of your best scores out of the sum of their questions. */
  quiz: { best: number; total: number } | null;
  tokens: number;
}

export function listCourses(opts: { q?: string; tag?: string; archived?: boolean } = {}): CourseSummary[] {
  const d = getDb();
  const rows = d
    .prepare(
      `select c.*,
        (select count(*) from lesson l where l.course_id = c.id and l.current = 1) as total,
        (select count(*) from lesson l where l.course_id = c.id and l.current = 1 and l.status = 'ready') as written,
        (select count(*) from lesson l where l.course_id = c.id and l.status = 'generating') as writing,
        (select count(*) from lesson l where l.course_id = c.id and l.current = 1 and l.status = 'failed') as failed,
        (select count(*) from lesson_state s where s.course_id = c.id and s.completed_at is not null) as completed,
        (select sum(quiz_best) from lesson_state s where s.course_id = c.id) as quiz_best,
        (select sum(quiz_total) from lesson_state s where s.course_id = c.id and s.quiz_best is not null) as quiz_total,
        (select coalesce(sum(input_tokens + output_tokens), 0) from usage u where u.course_id = c.id) as tokens
       from course c
       where (? = 1 and c.archived_at is not null or ? = 0 and c.archived_at is null)
       order by coalesce(c.last_opened_at, c.updated_at) desc`,
    )
    .all(opts.archived ? 1 : 0, opts.archived ? 1 : 0) as Record<string, unknown>[];
  const q = opts.q?.trim().toLowerCase();
  return rows
    .map((r) => ({
      id: r.id as string,
      topic: r.topic as string,
      title: r.title as string,
      description: (r.description as string | null) ?? null,
      level: r.level as CourseLevel,
      status: r.status as CourseSummary["status"],
      error: (r.error as string | null) ?? null,
      tags: JSON.parse((r.tags as string) || "[]") as string[],
      archived: !!r.archived_at,
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      lastOpenedAt: (r.last_opened_at as string | null) ?? null,
      lastLesson: (r.last_lesson as number | null) ?? null,
      lessons: { total: Number(r.total), written: Number(r.written), writing: Number(r.writing), completed: Number(r.completed), failed: Number(r.failed) },
      quiz: r.quiz_total ? { best: Number(r.quiz_best ?? 0), total: Number(r.quiz_total) } : null,
      tokens: Number(r.tokens),
    }))
    .filter((c) => (!q || `${c.title} ${c.topic} ${c.tags.join(" ")}`.toLowerCase().includes(q)) && (!opts.tag || c.tags.includes(opts.tag)));
}

export function allTags(): string[] {
  const rows = getDb().prepare("select tags from course where archived_at is null").all() as { tags: string }[];
  return [...new Set(rows.flatMap((r) => JSON.parse(r.tags || "[]") as string[]))].sort((a, b) => a.localeCompare(b));
}

export interface LessonRow {
  ordinal: number;
  title: string;
  summary: string;
  module: number;
  status: "pending" | "generating" | "ready" | "failed";
  stage: LessonStage | null;
  error: string | null;
  version: number;
  versions: number;
  /** A new version is being written beside the one shown. */
  newVersion: boolean;
  completedAt: string | null;
  bookmarkedAt: string | null;
  hasNote: boolean;
  quizBest: number | null;
  quizTotal: number | null;
}

export interface CourseDetail extends CourseSummary {
  archivedAt: string | null;
  brief: string | null;
  lessonCount: number | null;
  model: string | null;
  outline: CourseOutline | null;
  modules: { title: string; summary: string; lessons: LessonRow[] }[];
  lessonList: LessonRow[];
  facts: CourseFacts | null;
  latest: CourseLatest | null;
}

export function getCourse(id: string): CourseDetail | null {
  const d = getDb();
  const c = d.prepare("select * from course where id = ?").get(id) as Record<string, unknown> | undefined;
  if (!c) return null;
  const summary = listCourses({ archived: !!c.archived_at }).find((x) => x.id === id)!;
  const outline = json<CourseOutline>(c.outline as string | null);
  const flat = outline ? outline.modules.flatMap((m, mi) => m.lessons.map((l) => ({ ...l, module: mi }))) : [];
  const lessons = d.prepare("select ordinal, title, status, stage, error, version from lesson where course_id = ? and current = 1 order by ordinal").all(id) as { ordinal: number; title: string; status: LessonRow["status"]; stage: LessonStage | null; error: string | null; version: number }[];
  const versions = new Map((d.prepare("select ordinal, count(*) as n, sum(case when status = 'generating' and current = 0 then 1 else 0 end) as fresh from lesson where course_id = ? group by ordinal").all(id) as { ordinal: number; n: number; fresh: number }[]).map((v) => [v.ordinal, v]));
  const states = new Map((d.prepare("select * from lesson_state where course_id = ?").all(id) as { ordinal: number; completed_at: string | null; bookmarked_at: string | null; note: string | null; quiz_best: number | null; quiz_total: number | null }[]).map((s) => [s.ordinal, s]));
  const rows: LessonRow[] = lessons.map((l) => {
    const s = states.get(l.ordinal);
    const v = versions.get(l.ordinal);
    return {
      ...l,
      summary: flat[l.ordinal]?.summary ?? "",
      module: flat[l.ordinal]?.module ?? 0,
      versions: v?.n ?? 1,
      newVersion: (v?.fresh ?? 0) > 0,
      completedAt: s?.completed_at ?? null,
      bookmarkedAt: s?.bookmarked_at ?? null,
      hasNote: !!s?.note?.trim(),
      quizBest: s?.quiz_best ?? null,
      quizTotal: s?.quiz_total ?? null,
    };
  });
  return {
    ...summary,
    archivedAt: (c.archived_at as string | null) ?? null,
    brief: (c.brief as string | null) ?? null,
    lessonCount: (c.lesson_count as number | null) ?? null,
    model: (c.model as string | null) ?? null,
    outline,
    modules: outline ? outline.modules.map((m, mi) => ({ title: m.title, summary: m.summary, lessons: rows.filter((r) => r.module === mi) })) : [],
    lessonList: rows,
    facts: json<CourseFacts>(c.facts as string | null),
    latest: json<CourseLatest>(c.latest as string | null),
  };
}

export interface LessonVideoView extends LessonVideo {
  myRating: "up" | "ok" | "down" | null;
  myReason: string | null;
}

export interface LessonDetail {
  ordinal: number;
  version: number;
  current: boolean;
  title: string;
  status: LessonRow["status"];
  stage: LessonStage | null;
  error: string | null;
  content: LessonContent | null;
  sources: LessonSources | null;
  videos: LessonVideoView[];
  videosNote: "not_configured" | "quota" | "unavailable" | "blocked" | null;
  model: string | null;
  seconds: number | null;
  tokens: number | null;
  writtenAt: string;
  versions: { version: number; current: boolean; status: LessonRow["status"]; stage: LessonStage | null; error: string | null; createdAt: string }[];
  state: { completedAt: string | null; bookmarkedAt: string | null; note: string | null; quizBest: number | null; quizTotal: number | null } | null;
  total: number;
  courseTitle: string;
}

export function getLesson(courseId: string, ordinal: number, version?: number): LessonDetail | null {
  const d = getDb();
  const row = (
    version
      ? d.prepare("select * from lesson where course_id = ? and ordinal = ? and version = ?").get(courseId, ordinal, version)
      : d.prepare("select * from lesson where course_id = ? and ordinal = ? and current = 1").get(courseId, ordinal)
  ) as Record<string, unknown> | undefined;
  if (!row) return null;
  const course = d.prepare("select title from course where id = ?").get(courseId) as { title: string };
  const total = (d.prepare("select count(*) as n from lesson where course_id = ? and current = 1").get(courseId) as { n: number }).n;
  const versions = d.prepare("select version, current, status, stage, error, created_at from lesson where course_id = ? and ordinal = ? order by version asc").all(courseId, ordinal) as { version: number; current: number; status: LessonRow["status"]; stage: LessonStage | null; error: string | null; created_at: string }[];
  const s = d.prepare("select * from lesson_state where course_id = ? and ordinal = ?").get(courseId, ordinal) as { completed_at: string | null; bookmarked_at: string | null; note: string | null; quiz_best: number | null; quiz_total: number | null } | undefined;
  const videos = json<LessonVideo[]>(row.videos as string | null) ?? [];
  const mine = myRatings(videos.map((v) => v.videoId));
  const reasons = new Map(
    videos.length
      ? (d.prepare(`select video_id, reason from video_rating where video_id in (${videos.map(() => "?").join(",")})`).all(...videos.map((v) => v.videoId)) as { video_id: string; reason: string | null }[]).map((r) => [r.video_id, r.reason])
      : [],
  );
  return {
    ordinal,
    version: row.version as number,
    current: !!row.current,
    title: row.title as string,
    status: row.status as LessonRow["status"],
    stage: (row.stage as LessonStage | null) ?? null,
    error: (row.error as string | null) ?? null,
    content: json<LessonContent>(row.content as string | null),
    sources: json<LessonSources>(row.sources as string | null),
    // A video you hid since stays out of the lesson.
    videos: videos.filter((v) => !mine.get(v.videoId)?.hidden).map((v) => ({ ...v, myRating: mine.get(v.videoId)?.rating ?? null, myReason: reasons.get(v.videoId) ?? null })),
    videosNote: (row.videos_note as LessonDetail["videosNote"]) ?? null,
    model: (row.model as string | null) ?? null,
    seconds: (row.seconds as number | null) ?? null,
    tokens: row.input_tokens === null || row.input_tokens === undefined ? null : Number(row.input_tokens) + Number(row.output_tokens ?? 0),
    writtenAt: row.updated_at as string,
    versions: versions.map((v) => ({ version: v.version, current: !!v.current, status: v.status, stage: v.stage, error: v.error, createdAt: v.created_at })),
    state: s ? { completedAt: s.completed_at, bookmarkedAt: s.bookmarked_at, note: s.note, quizBest: s.quiz_best, quizTotal: s.quiz_total } : null,
    total,
    courseTitle: course.title,
  };
}

/** Tokens spent, by kind of call: shown in Settings and in the README's cost figures. */
export function usageTotals(courseId?: string) {
  const rows = getDb()
    .prepare(`select kind, count(*) as calls, sum(input_tokens) as input, sum(output_tokens) as output, sum(seconds) as seconds from usage ${courseId ? "where course_id = ?" : ""} group by kind`)
    .all(...(courseId ? [courseId] : [])) as { kind: string; calls: number; input: number; output: number; seconds: number }[];
  return rows;
}
