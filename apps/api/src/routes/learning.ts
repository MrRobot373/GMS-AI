/**
 * GEM AI Learning (docs/15-gem-ai.md). A course is its owner's: only they change it. Others see it
 * in two cases (viewCourse): a workspace admin reviewing it once it's submitted for review, and
 * everyone in the workspace once a reviewer has approved it (read-only, each with their own
 * progress). Anyone else gets "not found".
 */
import { and, asc, course, courseLesson, courseLessonReport, courseLessonState, desc, eq, inArray, isNotNull, isNull, ne, sql, user, videoFeedback, webImage, type CourseLatest, type CourseReview, type DB, type LessonVerification, type LessonVideo } from "@aatmiq/db";
import { courseCreateSchema, courseReviewSchema, courseUpdateSchema, lessonReportSchema, lessonStateSchema, videoFeedbackSchema, workspaceCan, type WorkspaceRole } from "@aatmiq/shared";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { audit, getMembership, parse, requireUser, type AppContext, type SessionUser } from "../context";
import { badRequest, forbidden, notFound } from "../errors";
import { localeOf, tr, type Locale } from "../i18n";
import { getGemSettings, requireModule, webSearchDeps } from "../services/gem";
import { LATEST_FRESH_MS } from "../services/learning-latest";
import { webSearchReady } from "../services/web-search";
import { checkLearningLimits, flatLessons, modelFor } from "../services/learning";
import { blockedAmong, NO_COUNTS, videoCounts } from "../services/lesson-videos";
import { pictureMode } from "../services/pictures";
import { isVideoId } from "../services/youtube";

const VIDEO_RECHECK_MS = 7 * 86_400_000;

async function ownCourse(ctx: AppContext, u: SessionUser, id: string) {
  const [c] = await ctx.db.select().from(course).where(eq(course.id, id));
  if (!c || c.userId !== u.id) throw notFound("Course not found");
  await requireModule(ctx, u, c.workspaceId, "learning");
  return c;
}

/** Who may review courses in a workspace: its admins (and the organization's). */
async function isReviewer(ctx: AppContext, u: SessionUser, workspaceId: string) {
  const m = await getMembership(ctx.db, workspaceId, u.id);
  return workspaceCan(u.orgRole, (m?.role as WorkspaceRole | undefined) ?? null, "workspace.members.manage");
}

type CourseRole = "owner" | "reviewer" | "learner";

/**
 * A course this person may open, and as whom: its owner; a reviewer while it's submitted for review
 * (or after, to see what they approved); anyone in the workspace once it's shared.
 */
async function viewCourse(ctx: AppContext, u: SessionUser, id: string) {
  const [c] = await ctx.db.select().from(course).where(eq(course.id, id));
  if (!c) throw notFound("Course not found");
  if (c.userId === u.id) {
    await requireModule(ctx, u, c.workspaceId, "learning");
    return { c, role: "owner" as CourseRole };
  }
  // Not theirs: nothing about it (not even that it exists) unless it's shared or theirs to review.
  if (!c.sharedAt && c.review?.status !== "submitted") throw notFound("Course not found");
  await requireModule(ctx, u, c.workspaceId, "learning").catch(() => {
    throw notFound("Course not found");
  });
  if (c.review?.status === "submitted" && (await isReviewer(ctx, u, c.workspaceId))) return { c, role: "reviewer" as CourseRole };
  if (c.sharedAt) return { c, role: "learner" as CourseRole };
  throw notFound("Course not found");
}

const ordinalParam = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 1000) throw badRequest("That lesson doesn't exist.");
  return n;
};

/** Each lesson's current version (title, status) with the person's progress on it. */
async function lessonList(db: DB, courseId: string, userId: string) {
  return db
    .select({
      id: courseLesson.id,
      ordinal: courseLesson.ordinal,
      title: courseLesson.title,
      status: courseLesson.status,
      version: courseLesson.version,
      completedAt: courseLessonState.completedAt,
      bookmarkedAt: courseLessonState.bookmarkedAt,
    })
    .from(courseLesson)
    .leftJoin(courseLessonState, and(eq(courseLessonState.courseId, courseLesson.courseId), eq(courseLessonState.ordinal, courseLesson.ordinal), eq(courseLessonState.userId, userId)))
    .where(and(eq(courseLesson.courseId, courseId), eq(courseLesson.current, true)))
    .orderBy(asc(courseLesson.ordinal));
}

/** A check's own texts (why it didn't happen, a failed search, a value still wrong) in the person's language. */
const verificationIn = (locale: Locale, v: LessonVerification | null) =>
  v && {
    ...v,
    reason: v.reason ? tr(locale, v.reason) : (v.reason ?? null),
    researchNote: v.researchNote ? tr(locale, v.researchNote) : (v.researchNote ?? null),
    issues: v.issues.map((i) => (i.open ? { ...i, problem: tr(locale, i.problem), fix: tr(locale, i.fix) } : i)),
  };

/**
 * A lesson's videos as this person sees them: without the ones an admin blocked (until the next
 * check drops them), each with their own rating and the organization's counts.
 */
async function videosShown(db: DB, userId: string, videos: LessonVideo[] | null) {
  if (!videos?.length) return videos;
  const ids = videos.map((v) => v.videoId);
  const [blocked, counts, mine] = await Promise.all([
    blockedAmong(db, ids),
    videoCounts(db, ids),
    db.select({ videoId: videoFeedback.videoId, rating: videoFeedback.rating, reason: videoFeedback.reason }).from(videoFeedback).where(and(eq(videoFeedback.userId, userId), inArray(videoFeedback.videoId, ids))),
  ]);
  return videos
    .filter((v) => !blocked.has(v.videoId))
    .map((v) => {
      const m = mine.find((x) => x.videoId === v.videoId);
      return { ...v, myRating: m?.rating ?? null, myReason: m?.reason ?? null, counts: counts.get(v.videoId) ?? NO_COUNTS };
    });
}

export async function learningRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  /** The person's library: search (title, topic, tags), a tag, bookmarked only, archived. */
  app.get<{ Querystring: { workspaceId: string; q?: string; tag?: string; archived?: string } }>("/api/learning/courses", async (req) => {
    const u = await requireUser(ctx, req);
    await requireModule(ctx, u, req.query.workspaceId, "learning");
    const q = req.query.q?.trim().slice(0, 200);
    const like = q ? `%${q.replace(/[%_\\]/g, "\\$&")}%` : null;
    // Raw "course"."id": inside these subqueries Drizzle would print a bare "id" (the lesson's own).
    const cid = sql.raw(`"course"."id"`);
    const rows = await db
      .select({
        id: course.id,
        title: course.title,
        topic: course.topic,
        level: course.level,
        tags: course.tags,
        status: course.status,
        error: course.error,
        lastLesson: course.lastLesson,
        lastOpenedAt: course.lastOpenedAt,
        archivedAt: course.archivedAt,
        createdAt: course.createdAt,
        updatedAt: course.updatedAt,
        review: course.review,
        sharedAt: course.sharedAt,
        lessons: sql<number>`(select count(*)::int from course_lesson l where l.course_id = ${cid} and l.current)`,
        ready: sql<number>`(select count(*)::int from course_lesson l where l.course_id = ${cid} and l.current and l.status = 'ready')`,
        completed: sql<number>`(select count(*)::int from course_lesson_state s where s.course_id = ${cid} and s.user_id = ${u.id} and s.completed_at is not null)`,
        bookmarks: sql<number>`(select count(*)::int from course_lesson_state s where s.course_id = ${cid} and s.user_id = ${u.id} and s.bookmarked_at is not null)`,
      })
      .from(course)
      .where(
        and(
          eq(course.workspaceId, req.query.workspaceId),
          eq(course.userId, u.id),
          req.query.archived === "1" ? isNotNull(course.archivedAt) : isNull(course.archivedAt),
          like ? sql`(${course.title} ilike ${like} or ${course.topic} ilike ${like} or exists (select 1 from unnest(${course.tags}) t where t ilike ${like}))` : undefined,
          req.query.tag ? sql`${req.query.tag} = any(${course.tags})` : undefined,
        ),
      )
      .orderBy(desc(sql`coalesce(${course.lastOpenedAt}, ${course.createdAt})`))
      .limit(300);
    const locale = localeOf(req);
    return rows.map((r) => ({ ...r, error: r.error && tr(locale, r.error) }));
  });

  /**
   * Team courses: the workspace's courses a reviewer approved, other people's (each person's own
   * progress on them). For a reviewer, also the ones waiting for review.
   */
  app.get<{ Querystring: { workspaceId: string } }>("/api/learning/team", async (req) => {
    const u = await requireUser(ctx, req);
    await requireModule(ctx, u, req.query.workspaceId, "learning");
    const cid = sql.raw(`"course"."id"`);
    const cols = {
      id: course.id,
      title: course.title,
      topic: course.topic,
      level: course.level,
      tags: course.tags,
      review: course.review,
      sharedAt: course.sharedAt,
      author: user.name,
      lessons: sql<number>`(select count(*)::int from course_lesson l where l.course_id = ${cid} and l.current)`,
      completed: sql<number>`(select count(*)::int from course_lesson_state s where s.course_id = ${cid} and s.user_id = ${u.id} and s.completed_at is not null)`,
      reports: sql<number>`(select count(*)::int from course_lesson_report r where r.course_id = ${cid} and r.resolved_at is null)`,
    };
    const shared = await db
      .select(cols)
      .from(course)
      .innerJoin(user, eq(user.id, course.userId))
      .where(and(eq(course.workspaceId, req.query.workspaceId), ne(course.userId, u.id), isNotNull(course.sharedAt), isNull(course.archivedAt)))
      .orderBy(desc(course.sharedAt))
      .limit(300);
    const toReview = (await isReviewer(ctx, u, req.query.workspaceId))
      ? await db
          .select(cols)
          .from(course)
          .innerJoin(user, eq(user.id, course.userId))
          .where(and(eq(course.workspaceId, req.query.workspaceId), ne(course.userId, u.id), sql`${course.review}->>'status' = 'submitted'`))
          .orderBy(asc(sql`${course.review}->>'submittedAt'`))
          .limit(100)
      : [];
    return { shared, toReview };
  });

  /** Tags in use in the person's library. */
  app.get<{ Querystring: { workspaceId: string } }>("/api/learning/tags", async (req) => {
    const u = await requireUser(ctx, req);
    await requireModule(ctx, u, req.query.workspaceId, "learning");
    const rows = (await db.execute(sql`
      select t as tag, count(*)::int as n from course, unnest(course.tags) t
      where course.workspace_id = ${req.query.workspaceId} and course.user_id = ${u.id} and course.archived_at is null
      group by t order by n desc, t limit 100`)) as unknown as { tag: string; n: number }[];
    return rows;
  });

  /** Bookmarked lessons across the person's courses. */
  app.get<{ Querystring: { workspaceId: string } }>("/api/learning/bookmarks", async (req) => {
    const u = await requireUser(ctx, req);
    await requireModule(ctx, u, req.query.workspaceId, "learning");
    return db
      .select({ courseId: course.id, courseTitle: course.title, ordinal: courseLesson.ordinal, title: courseLesson.title, bookmarkedAt: courseLessonState.bookmarkedAt })
      .from(courseLessonState)
      .innerJoin(course, eq(course.id, courseLessonState.courseId))
      .innerJoin(courseLesson, and(eq(courseLesson.courseId, course.id), eq(courseLesson.ordinal, courseLessonState.ordinal), eq(courseLesson.current, true)))
      .where(and(eq(courseLessonState.userId, u.id), eq(course.userId, u.id), eq(course.workspaceId, req.query.workspaceId), isNotNull(courseLessonState.bookmarkedAt)))
      .orderBy(desc(courseLessonState.bookmarkedAt))
      .limit(200);
  });

  /** Out of tokens: refused now (402), not a course or lesson that fails in the background. The jobs' own check. */
  const budgetFirst = (workspaceId: string, userId: string, text: string) => modelFor(ctx, { workspaceId, userId, text });

  app.post("/api/learning/courses", async (req) => {
    const u = await requireUser(ctx, req);
    const body = parse(courseCreateSchema, req.body);
    await requireModule(ctx, u, body.workspaceId, "learning");
    await checkLearningLimits(ctx, u.id, "course");
    await budgetFirst(body.workspaceId, u.id, `Design a ${body.level} engineering course on ${body.topic}`);
    const [c] = await db
      .insert(course)
      .values({ workspaceId: body.workspaceId, userId: u.id, topic: body.topic, level: body.level, title: body.topic, tags: [...new Set(body.tags ?? [])], brief: body.brief || null, lessonCount: body.lessons ?? null })
      .returning();
    await audit(ctx, { actor: u, action: "course.created", workspaceId: body.workspaceId, targetType: "course", targetId: c!.id, meta: { level: body.level, lessons: body.lessons ?? null, brief: !!body.brief } });
    void ctx.learning.outline(c!.id);
    return c;
  });

  app.get<{ Params: { id: string } }>("/api/learning/courses/:id", async (req) => {
    const u = await requireUser(ctx, req);
    const { c, role } = await viewCourse(ctx, u, req.params.id);
    const lessons = await lessonList(db, c.id, u.id);
    const reports = await db
      .select({ ordinal: courseLessonReport.ordinal, n: sql<number>`count(*)::int` })
      .from(courseLessonReport)
      .where(and(eq(courseLessonReport.courseId, c.id), isNull(courseLessonReport.resolvedAt)))
      .groupBy(courseLessonReport.ordinal);
    const [author] = role === "owner" ? [{ name: u.name }] : await db.select({ name: user.name }).from(user).where(eq(user.id, c.userId));
    const locale = localeOf(req);
    // The outline's modules, each with the lessons it holds.
    const modules = c.outline
      ? (() => {
          const flat = flatLessons(c.outline);
          return c.outline.modules.map((m, mi) => ({
            title: m.title,
            summary: m.summary,
            lessons: flat.map((l, i) => ({ ...l, ordinal: i })).filter((l) => l.module === mi).map((l) => ({ ...lessons.find((x) => x.ordinal === l.ordinal), summary: l.summary, ordinal: l.ordinal })),
          }));
        })()
      : [];
    const latest = c.latest && { ...c.latest, error: c.latest.error ? tr(locale, c.latest.error) : null };
    return {
      ...c,
      error: c.error && tr(locale, c.error),
      latest,
      modules,
      lessons: lessons.map((l) => ({ ...l, reports: reports.find((r) => r.ordinal === l.ordinal)?.n ?? 0 })),
      role,
      author: author?.name ?? null,
      canReview: role === "reviewer",
    };
  });

  /**
   * Latest developments: what's new in the course's field, from the past year's web pages, written in
   * the background (the earlier points stay until the new ones are ready). Asked again within ten
   * minutes of the last, it keeps those.
   */
  app.post<{ Params: { id: string } }>("/api/learning/courses/:id/latest", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    if (c.status !== "ready" || !c.outline) throw badRequest("The course's outline isn't ready yet.");
    if (c.latest?.status === "generating") return { ok: true, status: "generating" };
    if (c.latest?.status === "ready" && c.latest.generatedAt && Date.now() - Date.parse(c.latest.generatedAt) < LATEST_FRESH_MS) return { ok: true, status: "ready" };
    if (!webSearchReady(await webSearchDeps(ctx))) throw badRequest("Web search isn't set up. An admin can choose a provider in Admin → Settings → GEM AI.");
    await budgetFirst(c.workspaceId, u.id, `Summarize recent developments in ${c.topic}`);
    const latest: CourseLatest = { points: [], sources: [], ...c.latest, status: "generating", startedAt: new Date().toISOString(), error: null };
    // Claimed in one statement, so two requests at once start one job.
    const claimed = await db
      .update(course)
      .set({ latest, updatedAt: c.updatedAt })
      .where(and(eq(course.id, c.id), sql`(${course.latest} is null or ${course.latest}->>'status' <> 'generating')`))
      .returning({ id: course.id });
    if (!claimed.length) return { ok: true, status: "generating" };
    void ctx.learning.latest(c.id);
    await audit(ctx, { actor: u, action: "course.latest", workspaceId: c.workspaceId, targetType: "course", targetId: c.id });
    return { ok: true, status: "generating" };
  });

  app.patch<{ Params: { id: string } }>("/api/learning/courses/:id", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const body = parse(courseUpdateSchema, req.body);
    const set: Partial<typeof course.$inferInsert> = {};
    if (body.title !== undefined) set.title = body.title;
    if (body.tags !== undefined) set.tags = [...new Set(body.tags)];
    if (body.archived !== undefined) set.archivedAt = body.archived ? new Date() : null;
    if (body.lastLesson !== undefined) set.lastLesson = body.lastLesson;
    const [updated] = await db.update(course).set(set).where(eq(course.id, c.id)).returning();
    return updated;
  });

  app.delete<{ Params: { id: string } }>("/api/learning/courses/:id", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    await db.delete(course).where(eq(course.id, c.id));
    await audit(ctx, { actor: u, action: "course.deleted", workspaceId: c.workspaceId, targetType: "course", targetId: c.id });
    return { ok: true };
  });

  /** A failed outline: try again. */
  app.post<{ Params: { id: string } }>("/api/learning/courses/:id/retry", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    if (c.status !== "failed") throw badRequest("Only a course whose outline failed can be retried.");
    await checkLearningLimits(ctx, u.id, "lesson");
    await budgetFirst(c.workspaceId, u.id, `Design a ${c.level} engineering course on ${c.topic}`);
    await db.update(course).set({ status: "generating", error: null }).where(eq(course.id, c.id));
    void ctx.learning.outline(c.id);
    return { ok: true };
  });

  /** A saved lesson (the current version, or ?version=n). Never regenerates it. */
  app.get<{ Params: { id: string; ordinal: string }; Querystring: { version?: string } }>("/api/learning/courses/:id/lessons/:ordinal", async (req) => {
    const u = await requireUser(ctx, req);
    const { c, role } = await viewCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const version = req.query.version ? Number(req.query.version) : null;
    const [l] = await db
      .select()
      .from(courseLesson)
      .where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), version ? eq(courseLesson.version, version) : eq(courseLesson.current, true)));
    if (!l) throw notFound("Lesson not found");
    const versions = await db
      .select({ version: courseLesson.version, status: courseLesson.status, current: courseLesson.current, stage: courseLesson.stage, error: courseLesson.error, createdAt: courseLesson.createdAt })
      .from(courseLesson)
      .where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal)))
      .orderBy(asc(courseLesson.version));
    const [state] = await db.select().from(courseLessonState).where(and(eq(courseLessonState.courseId, c.id), eq(courseLessonState.ordinal, ordinal), eq(courseLessonState.userId, u.id)));
    if (role === "owner") await db.update(course).set({ lastLesson: ordinal, lastOpenedAt: new Date() }).where(eq(course.id, c.id));
    if (l.status === "ready" && l.videos?.length && (!l.videosCheckedAt || Date.now() - l.videosCheckedAt.getTime() > VIDEO_RECHECK_MS)) void ctx.learning.refreshVideos(l.id);
    const total = (await lessonList(db, c.id, u.id)).length;
    const locale = localeOf(req);
    // The organization's lesson check: "Check this lesson" is offered only when it's on.
    const canCheck = role === "owner" && (await getGemSettings(db)).lessonCheck;
    // Reports: all of them for the owner and a reviewer; a learner sees their own.
    const reports = await db
      .select({ id: courseLessonReport.id, text: courseLessonReport.text, createdAt: courseLessonReport.createdAt, resolvedAt: courseLessonReport.resolvedAt, by: user.name, mine: sql<boolean>`${courseLessonReport.userId} = ${u.id}` })
      .from(courseLessonReport)
      .leftJoin(user, eq(user.id, courseLessonReport.userId))
      .where(and(eq(courseLessonReport.courseId, c.id), eq(courseLessonReport.ordinal, ordinal), role === "learner" ? eq(courseLessonReport.userId, u.id) : undefined))
      .orderBy(desc(courseLessonReport.createdAt))
      .limit(50);
    return {
      ...l,
      error: l.error && tr(locale, l.error),
      verification: verificationIn(locale, l.verification),
      videos: await videosShown(db, u.id, l.videos),
      images: l.images && { status: l.images.status, note: l.images.note ?? null, items: l.images.items },
      // "Find pictures" is offered to the owner, where pictures are on.
      canPicture: role === "owner" && (await pictureMode(ctx, "learning")) !== "off",
      // Why a version that wasn't made failed ("Check this lesson" that didn't finish, say).
      versions: versions.map((v) => ({ ...v, error: v.error && tr(locale, v.error) })),
      state: state ?? null,
      total,
      courseTitle: c.title,
      canCheck,
      role,
      reports,
    };
  });

  /**
   * Rate one of a lesson's videos (Helpful, Okay, Not helpful, with an optional reason for Not
   * helpful), or take the rating back with null. One rating per person and video; the course's
   * owner only, and the video must be one this lesson (any of its versions) offers.
   */
  app.put<{ Params: { id: string; ordinal: string; videoId: string } }>("/api/learning/courses/:id/lessons/:ordinal/videos/:videoId/feedback", async (req) => {
    const u = await requireUser(ctx, req);
    const { c } = await viewCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const body = parse(videoFeedbackSchema, req.body);
    const videoId = req.params.videoId;
    const versions = isVideoId(videoId)
      ? await db.select({ id: courseLesson.id, current: courseLesson.current, videos: courseLesson.videos }).from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal)))
      : [];
    // The version shown first, when more than one has it.
    const holder = versions.filter((v) => v.videos?.some((x) => x.videoId === videoId)).sort((a, b) => Number(b.current) - Number(a.current))[0];
    if (!holder) throw notFound("That video isn't in this lesson.");
    const reason = body.rating === "down" ? (body.reason ?? null) : null;
    if (body.rating === null) await db.delete(videoFeedback).where(and(eq(videoFeedback.userId, u.id), eq(videoFeedback.videoId, videoId)));
    else
      await db
        .insert(videoFeedback)
        .values({ userId: u.id, lessonId: holder.id, videoId, rating: body.rating, reason })
        .onConflictDoUpdate({ target: [videoFeedback.userId, videoFeedback.videoId], set: { rating: body.rating, reason, lessonId: holder.id, updatedAt: new Date() } });
    const counts = (await videoCounts(db, [videoId])).get(videoId) ?? NO_COUNTS;
    return { myRating: body.rating, myReason: reason, counts };
  });

  /** Look for the current lesson's pictures (again): one written before lessons had pictures, or that got none. */
  app.post<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/images", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    if ((await pictureMode(ctx, "learning")) === "off") throw badRequest("Pictures are turned off for your organization.");
    const ordinal = ordinalParam(req.params.ordinal);
    await budgetFirst(c.workspaceId, u.id, c.topic);
    // Claimed in one statement, so two requests at once start one search.
    const [l] = await db
      .update(courseLesson)
      .set({ images: sql`jsonb_build_object('status', 'finding', 'items', '[]'::jsonb, 'removed', coalesce(${courseLesson.images}->'removed', '[]'::jsonb))`, updatedAt: sql`${courseLesson.updatedAt}` })
      .where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.current, true), eq(courseLesson.status, "ready"), sql`coalesce(${courseLesson.images}->>'status', '') <> 'finding'`))
      .returning({ id: courseLesson.id });
    if (l) void ctx.learning.images(c.id, l.id);
    return { ok: true };
  });

  /** Take a picture out of a lesson; it isn't offered to that lesson again. */
  app.delete<{ Params: { id: string; ordinal: string; imageId: string } }>("/api/learning/courses/:id/lessons/:ordinal/images/:imageId", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const { imageId } = req.params;
    const rows = await db
      .select({ id: courseLesson.id, images: courseLesson.images })
      .from(courseLesson)
      .where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinalParam(req.params.ordinal))));
    const having = rows.filter((l) => l.images?.items.some((i) => i.id === imageId));
    if (!having.length) throw notFound("That picture isn't in this lesson.");
    const [img] = await db.select({ url: webImage.url }).from(webImage).where(eq(webImage.id, imageId));
    for (const l of having)
      await ctx.learning.changeImages(l.id, (now) => ({ ...now, items: now.items.filter((i) => i.id !== imageId), removed: [...new Set([...(now.removed ?? []), ...(img ? [img.url] : [])])] }));
    return { ok: true };
  });

  /** Write a lesson that's waiting (or failed). */
  app.post<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/generate", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const [l] = await db.select().from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.current, true)));
    if (!l) throw notFound("Lesson not found");
    if (l.status === "ready" || l.status === "generating") return { ok: true, status: l.status };
    await checkLearningLimits(ctx, u.id, "lesson");
    await budgetFirst(c.workspaceId, u.id, c.topic);
    await db.update(courseLesson).set({ status: "generating", error: null }).where(eq(courseLesson.id, l.id));
    void ctx.learning.lesson(c.id, ordinal);
    return { ok: true, status: "generating" };
  });

  /**
   * A new version of a lesson; the old one is kept and stays current until the new one is ready.
   * The new version exists (generating) before this answers, so asking again finds it busy.
   */
  app.post<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/regenerate", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const [l] = await db.select().from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.current, true)));
    if (!l) throw notFound("Lesson not found");
    const [busy] = await db.select({ id: courseLesson.id }).from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.status, "generating")));
    if (busy) return { ok: true, status: "generating" };
    await checkLearningLimits(ctx, u.id, "lesson");
    await budgetFirst(c.workspaceId, u.id, c.topic);
    if (l.status === "ready") {
      if (!(await ctx.learning.regenerate(c.id, ordinal, l.title))) return { ok: true, status: "generating" };
    } else {
      // Not written yet (or failed): written in place, as /generate does.
      await db.update(courseLesson).set({ status: "generating", error: null }).where(eq(courseLesson.id, l.id));
      void ctx.learning.lesson(c.id, ordinal);
    }
    await audit(ctx, { actor: u, action: "lesson.regenerated", workspaceId: c.workspaceId, targetType: "course", targetId: c.id, meta: { ordinal } });
    return { ok: true, status: "generating" };
  });

  /**
   * Research and check the lesson shown, as a new version (its videos kept); counts against the
   * day's lessons like a new version. The current one stays until the checked one is ready, and
   * stays for good when the check doesn't finish. The new version exists (generating) before this
   * answers, so asking again finds it busy, even while it waits behind another lesson's job.
   */
  app.post<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/check", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    if (!(await getGemSettings(db)).lessonCheck) throw forbidden("Lesson checks are turned off for your organization.");
    const [l] = await db.select().from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.current, true)));
    if (!l) throw notFound("Lesson not found");
    const [busy] = await db.select({ id: courseLesson.id }).from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.status, "generating")));
    if (busy) return { ok: true, status: "generating" };
    if (l.status !== "ready" || !l.content) throw badRequest("Only a lesson that's been written can be checked.");
    await checkLearningLimits(ctx, u.id, "lesson");
    await budgetFirst(c.workspaceId, u.id, c.topic);
    if (!(await ctx.learning.check(c.id, ordinal, l.title))) return { ok: true, status: "generating" };
    await audit(ctx, { actor: u, action: "lesson.checked", workspaceId: c.workspaceId, targetType: "course", targetId: c.id, meta: { ordinal } });
    return { ok: true, status: "generating" };
  });

  /** Make an earlier version the one shown. */
  app.post<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/restore", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const { version } = parse(z.object({ version: z.number().int().min(1) }), req.body);
    const [l] = await db.select().from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.version, version)));
    if (!l || l.status !== "ready") throw badRequest("That version isn't available.");
    // Each version keeps its updatedAt: showing another one isn't writing a lesson (checkLearningLimits).
    const kept = { updatedAt: sql`${courseLesson.updatedAt}` };
    await db.transaction(async (tx) => {
      await tx.update(courseLesson).set({ current: false, ...kept }).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal)));
      await tx.update(courseLesson).set({ current: true, ...kept }).where(eq(courseLesson.id, l.id));
    });
    return { ok: true };
  });

  /** Write every lesson still waiting, one after another. */
  app.post<{ Params: { id: string } }>("/api/learning/courses/:id/generate-all", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    const waiting = await db
      .select({ ordinal: courseLesson.ordinal })
      .from(courseLesson)
      .where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.current, true), sql`${courseLesson.status} in ('pending', 'failed')`))
      .orderBy(asc(courseLesson.ordinal));
    await checkLearningLimits(ctx, u.id, "lesson");
    await budgetFirst(c.workspaceId, u.id, c.topic);
    for (const w of waiting) void ctx.learning.lesson(c.id, w.ordinal);
    return { ok: true, queued: waiting.length };
  });

  /** Mark complete, bookmark, keep a note on a lesson, or record a quiz attempt (the best score is kept). */
  app.put<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/state", async (req) => {
    const u = await requireUser(ctx, req);
    const { c } = await viewCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const body = parse(lessonStateSchema, req.body);
    const [l] = await db.select({ id: courseLesson.id }).from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal)));
    if (!l) throw notFound("Lesson not found");
    const set: Partial<typeof courseLessonState.$inferInsert> = {};
    if (body.completed !== undefined) set.completedAt = body.completed ? new Date() : null;
    if (body.bookmarked !== undefined) set.bookmarkedAt = body.bookmarked ? new Date() : null;
    if (body.note !== undefined) set.note = body.note;
    // The best attempt: a score as a share of its total, so a quiz that changed length still compares.
    const quiz = body.quiz
      ? {
          quizBest: sql`case when ${courseLessonState.quizBest} is null or ${courseLessonState.quizTotal} is null or ${body.quiz.score}::float / ${body.quiz.total} >= ${courseLessonState.quizBest}::float / greatest(${courseLessonState.quizTotal}, 1) then ${body.quiz.score} else ${courseLessonState.quizBest} end`,
          quizTotal: sql`case when ${courseLessonState.quizBest} is null or ${courseLessonState.quizTotal} is null or ${body.quiz.score}::float / ${body.quiz.total} >= ${courseLessonState.quizBest}::float / greatest(${courseLessonState.quizTotal}, 1) then ${body.quiz.total} else ${courseLessonState.quizTotal} end`,
        }
      : {};
    const [row] = await db
      .insert(courseLessonState)
      .values({ courseId: c.id, ordinal, userId: u.id, ...set, ...(body.quiz ? { quizBest: body.quiz.score, quizTotal: body.quiz.total } : {}) })
      .onConflictDoUpdate({ target: [courseLessonState.courseId, courseLessonState.ordinal, courseLessonState.userId], set: { ...set, ...quiz, updatedAt: new Date() } })
      .returning();
    return row;
  });

  /**
   * Report an error in a lesson. Anyone who can open the course can; the owner and a reviewer see
   * every report, and "Check this lesson" has the checker verify the open ones.
   */
  app.post<{ Params: { id: string; ordinal: string } }>("/api/learning/courses/:id/lessons/:ordinal/reports", async (req) => {
    const u = await requireUser(ctx, req);
    const { c } = await viewCourse(ctx, u, req.params.id);
    const ordinal = ordinalParam(req.params.ordinal);
    const body = parse(lessonReportSchema, req.body);
    const [l] = await db.select({ id: courseLesson.id }).from(courseLesson).where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.ordinal, ordinal), eq(courseLesson.current, true)));
    if (!l) throw notFound("Lesson not found");
    const [open] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(courseLessonReport)
      .where(and(eq(courseLessonReport.courseId, c.id), eq(courseLessonReport.userId, u.id), isNull(courseLessonReport.resolvedAt)));
    if ((open?.n ?? 0) >= 20) throw badRequest("You have 20 open reports on this course. Wait for a check to look at them.");
    const [r] = await db.insert(courseLessonReport).values({ courseId: c.id, ordinal, userId: u.id, text: body.text }).returning();
    await audit(ctx, { actor: u, action: "lesson.reported", workspaceId: c.workspaceId, targetType: "course", targetId: c.id, meta: { ordinal } });
    return r;
  });

  /**
   * Submit the course for expert review: a workspace admin reads it and approves it (it's shared with
   * the workspace) or sends it back with a note. Every lesson must be written first. A course already
   * shared stops being shared until it's approved again.
   */
  app.post<{ Params: { id: string } }>("/api/learning/courses/:id/submit", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    if (c.status !== "ready") throw badRequest("The course's outline isn't ready yet.");
    if (c.review?.status === "submitted") return { ok: true, review: c.review };
    const [notReady] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(courseLesson)
      .where(and(eq(courseLesson.courseId, c.id), eq(courseLesson.current, true), ne(courseLesson.status, "ready")));
    if ((notReady?.n ?? 0) > 0) throw badRequest("Write every lesson before you submit the course for review.");
    const review: CourseReview = { status: "submitted", submittedAt: new Date().toISOString() };
    await db.update(course).set({ review, sharedAt: null }).where(eq(course.id, c.id));
    await audit(ctx, { actor: u, action: "course.submitted", workspaceId: c.workspaceId, targetType: "course", targetId: c.id });
    return { ok: true, review };
  });

  /** A reviewer's decision: approve (shared with the workspace from now) or send back with a note. Not on one's own course. */
  app.post<{ Params: { id: string } }>("/api/learning/courses/:id/review", async (req) => {
    const u = await requireUser(ctx, req);
    const { c, role } = await viewCourse(ctx, u, req.params.id);
    if (role === "owner") throw forbidden("Someone else must review your course.");
    if (c.review?.status !== "submitted") throw badRequest("This course has been reviewed already.");
    if (role !== "reviewer") throw forbidden("Only a workspace admin can review courses.");
    const body = parse(courseReviewSchema, req.body);
    const now = new Date();
    const review: CourseReview = {
      status: body.decision === "approve" ? "approved" : "changes",
      submittedAt: c.review!.submittedAt,
      reviewerId: u.id,
      reviewerName: u.name,
      reviewedAt: now.toISOString(),
      note: body.note || null,
    };
    // Decided once: a second reviewer's click finds it decided already.
    const done = await db
      .update(course)
      .set({ review, sharedAt: body.decision === "approve" ? now : null })
      .where(and(eq(course.id, c.id), sql`${course.review}->>'status' = 'submitted'`))
      .returning({ id: course.id });
    if (!done.length) throw badRequest("This course has been reviewed already.");
    await audit(ctx, { actor: u, action: body.decision === "approve" ? "course.approved" : "course.changes_requested", workspaceId: c.workspaceId, targetType: "course", targetId: c.id });
    return { ok: true, review };
  });

  /** Stop sharing the course (or take it back from review). */
  app.post<{ Params: { id: string } }>("/api/learning/courses/:id/unshare", async (req) => {
    const u = await requireUser(ctx, req);
    const c = await ownCourse(ctx, u, req.params.id);
    await db.update(course).set({ review: null, sharedAt: null }).where(eq(course.id, c.id));
    await audit(ctx, { actor: u, action: "course.unshared", workspaceId: c.workspaceId, targetType: "course", targetId: c.id });
    return { ok: true };
  });
}
