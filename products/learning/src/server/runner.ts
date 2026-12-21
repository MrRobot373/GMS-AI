/**
 * Course generation in the background, one job at a time per course, picked up again after a restart.
 *
 *   create ─▶ key facts (web) ─▶ outline (with one correction for a lesson count that's off) ─▶ lesson 1
 *   lesson  ─▶ research (searches written by the fast model, plus the official docs) ─▶ writing ─▶ videos
 *
 * Every step records where it is (`lesson.stage`), so the page shows it live, and every model call is metered in the
 * usage table. A lesson that fails says why and can be tried again; a new version is written beside the current one,
 * which stays on show until the new one is ready.
 */
import { randomUUID } from "node:crypto";
import { factFallbackQueries, factSources, factsMessages, factsReplySchema, keepFacts } from "@/engine/facts";
import { errorText, generateJson } from "@/engine/generate";
import type { ChatMessage, ModelConfig, Usage } from "@/engine/gateway";
import { keepPoints, latestFallbackQueries, latestMessages, latestReplySchema, latestSearchError, latestSources, NO_POINTS, NOTHING_RECENT } from "@/engine/latest";
import { flatLessons, lessonMessages, LEVEL_TEXT, officialDocsQuery, outlineMessages, outlineReplySchema, querySchema, type OutlineAsk } from "@/engine/prompts";
import { cleanQueries, NO_RESEARCH, queryMessages, relevanceWords, researchLesson, researchQueries, type Research } from "@/engine/research";
import { lessonSchema, videoPicksSchema, type CourseLevel } from "@/engine/schemas";
import type { CourseFacts, CourseLatest, CourseOutline, LessonContent, LessonSources, LessonStage, LessonVideo } from "@/engine/types";
import { applyPicks, inSearchOrder, offerable, pickMessages, resolveVideoSource, videoCandidates, ytDlpRunner, type MyRating, type VideoDeps, type VideoOutcome } from "@/engine/videos";
import { webSearchReady, type WebResult } from "@/engine/web-search";
import { getDb, json, now, toJson } from "./db";
import { fastModelConfig, modelConfig, videoSettings, webDeps } from "./settings";

/** The small calls (queries, the video pick) never hold a lesson up for long: they have fallbacks. */
const SMALL_TIMEOUT_MS = 60_000;
/** A full lesson from a slow model: long, but never an endless wait. */
const LONG_TIMEOUT_MS = 20 * 60_000;

export interface CourseRow {
  id: string;
  topic: string;
  level: CourseLevel;
  brief: string | null;
  lesson_count: number | null;
  title: string;
  status: "generating" | "ready" | "failed";
  outline: string | null;
  facts: string | null;
  latest: string | null;
  updated_at: string;
}

export interface LessonRow {
  id: string;
  course_id: string;
  ordinal: number;
  version: number;
  current: number;
  title: string;
  status: "pending" | "generating" | "ready" | "failed";
  stage: LessonStage | null;
  error: string | null;
  content: string | null;
  sources: string | null;
  videos: string | null;
  videos_note: string | null;
  updated_at: string;
}

const db = () => getDb();
const courseRow = (id: string) => db().prepare("select * from course where id = ?").get(id) as CourseRow | undefined;
const currentLesson = (courseId: string, ordinal: number) => db().prepare("select * from lesson where course_id = ? and ordinal = ? and current = 1").get(courseId, ordinal) as LessonRow | undefined;
const setStage = (lessonId: string, stage: LessonStage) => db().prepare("update lesson set stage = ?, updated_at = ? where id = ?").run(stage, now(), lessonId);

function meter(courseId: string | null, kind: string, model: ModelConfig) {
  return (u: Usage, seconds: number) => {
    db().prepare("insert into usage (course_id, kind, model, input_tokens, output_tokens, estimated, seconds, at) values (?, ?, ?, ?, ?, ?, ?, ?)").run(courseId, kind, model.model, u.inputTokens, u.outputTokens, u.estimated ? 1 : 0, seconds, now());
  };
}

export interface NewCourse {
  topic: string;
  level: CourseLevel;
  brief?: string | null;
  lessonCount?: number | null;
  tags?: string[];
}

class Runner {
  private running = new Map<string, Promise<void>>();

  constructor(private log: (m: string, e?: unknown) => void) {}

  /** Wait for everything in flight (tests). */
  async idle() {
    while (this.running.size) await Promise.allSettled([...this.running.values()]);
  }

  private run(key: string, job: () => Promise<void>) {
    const prev = this.running.get(key) ?? Promise.resolve();
    const next = prev
      .then(job)
      .catch((e) => this.log(`job ${key} failed`, e))
      .finally(() => {
        if (this.running.get(key) === next) this.running.delete(key);
      });
    this.running.set(key, next);
    return next;
  }

  /** A new course: saved at once (the page shows it designing), its outline written in the background. */
  create(c: NewCourse): string {
    const id = randomUUID();
    const t = now();
    db()
      .prepare("insert into course (id, topic, level, brief, lesson_count, title, tags, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, 'generating', ?, ?)")
      .run(id, c.topic, c.level, c.brief || null, c.lessonCount ?? null, c.topic, JSON.stringify([...new Set((c.tags ?? []).map((x) => x.replace(/^#/, "")))]), t, t);
    void this.run(id, () => this.writeOutline(id));
    return id;
  }

  /** Design the outline again after it failed. */
  retryOutline(courseId: string) {
    db().prepare("update course set status = 'generating', error = null, updated_at = ? where id = ?").run(now(), courseId);
    void this.run(courseId, () => this.writeOutline(courseId));
  }

  /** Write a lesson that's waiting (or failed). */
  lesson(courseId: string, ordinal: number) {
    const l = currentLesson(courseId, ordinal);
    if (!l || l.status === "ready" || l.status === "generating") return;
    db().prepare("update lesson set status = 'generating', stage = null, error = null, updated_at = ? where id = ?").run(now(), l.id);
    void this.run(courseId, () => this.writeLesson(courseId, ordinal));
  }

  /** Every lesson not written yet, in order. */
  writeAll(courseId: string): number {
    const waiting = db().prepare("select ordinal from lesson where course_id = ? and current = 1 and status in ('pending', 'failed') order by ordinal").all(courseId) as { ordinal: number }[];
    for (const w of waiting) this.lesson(courseId, w.ordinal);
    return waiting.length;
  }

  /**
   * A new version of a written lesson, as a row that's "generating" as soon as this returns; the current one stays on
   * show until it's ready. False when one is being made already (checked and written in one transaction).
   */
  regenerate(courseId: string, ordinal: number): boolean {
    const d = db();
    d.exec("begin immediate");
    try {
      const busy = d.prepare("select 1 from lesson where course_id = ? and ordinal = ? and status = 'generating'").get(courseId, ordinal);
      const cur = currentLesson(courseId, ordinal);
      if (busy || !cur || cur.status !== "ready") {
        d.exec("rollback");
        return false;
      }
      const v = (d.prepare("select max(version) as v from lesson where course_id = ? and ordinal = ?").get(courseId, ordinal) as { v: number }).v + 1;
      const id = randomUUID();
      d.prepare("insert into lesson (id, course_id, ordinal, version, current, title, status, created_at, updated_at) values (?, ?, ?, ?, 0, ?, 'generating', ?, ?)").run(id, courseId, ordinal, v, cur.title, now(), now());
      d.exec("commit");
      void this.run(courseId, () => this.writeLesson(courseId, ordinal, id));
      return true;
    } catch (e) {
      d.exec("rollback");
      throw e;
    }
  }

  /** Show an earlier version again (it becomes the current one; the others are kept). */
  restore(courseId: string, ordinal: number, version: number): boolean {
    const d = db();
    const target = d.prepare("select id from lesson where course_id = ? and ordinal = ? and version = ? and status = 'ready'").get(courseId, ordinal, version) as { id: string } | undefined;
    if (!target) return false;
    d.exec("begin immediate");
    d.prepare("update lesson set current = 0 where course_id = ? and ordinal = ?").run(courseId, ordinal);
    d.prepare("update lesson set current = 1, updated_at = ? where id = ?").run(now(), target.id);
    d.exec("commit");
    return true;
  }

  /** Latest developments, as a job of its own so lessons aren't held up. */
  latest(courseId: string): boolean {
    const c = courseRow(courseId);
    if (!c?.outline) return false;
    const prev = json<CourseLatest>(c.latest);
    if (prev?.status === "generating") return true;
    const next: CourseLatest = { points: [], sources: [], ...prev, status: "generating", startedAt: now(), error: null };
    db().prepare("update course set latest = ? where id = ?").run(toJson(next), courseId);
    void this.run(`latest:${courseId}`, () => this.writeLatest(courseId));
    return true;
  }

  /* ───────────── The work ───────────── */

  /** Three searches written by one small call; when its reply is unusable or late, `fallback`. Never throws. */
  private async searchQueries(courseId: string, messages: ChatMessage[], fallback: string[], opts: { recentYear?: number; max?: number } = {}): Promise<string[]> {
    const model = fastModelConfig();
    try {
      const { value } = await generateJson({ model, messages, schema: querySchema, maxTokens: 600, attempts: 1, timeoutMs: SMALL_TIMEOUT_MS, onUsage: meter(courseId, "queries", model) });
      return cleanQueries(value.queries, fallback, opts);
    } catch {
      return fallback;
    }
  }

  /** The course's key facts, when web search is set up: three searches, the topic's pages, one call that lists what they state. Never throws. */
  private async researchFacts(c: CourseRow): Promise<CourseFacts | null> {
    try {
      const deps = webDeps();
      if (!webSearchReady(deps)) return null;
      const level = LEVEL_TEXT[c.level];
      // The first search is always the topic's own documentation: left to the small model, all three searches can land on one sub-area.
      const written = await this.searchQueries(c.id, queryMessages({ topic: c.topic, level, facts: true }), factFallbackQueries(c.topic));
      const first = factFallbackQueries(c.topic)[0]!;
      const queries = [first, ...written.filter((q) => q.toLowerCase() !== first.toLowerCase())].slice(0, 3);
      const sources = await factSources(deps, queries, relevanceWords(c.topic));
      if (!sources.length) return null;
      const model = modelConfig();
      const messages = factsMessages({ product: "Learning AI", topic: c.topic, level, brief: c.brief, sources });
      const r = await generateJson({ model, messages, schema: factsReplySchema, maxTokens: 4000, timeoutMs: LONG_TIMEOUT_MS, onUsage: meter(c.id, "facts", model) });
      const kept = keepFacts(r.value, sources);
      if (!kept.facts.length) return null;
      const facts: CourseFacts = { ...kept, queries, provider: deps.provider, generatedAt: now() };
      db().prepare("update course set facts = ? where id = ?").run(toJson(facts), c.id);
      return facts;
    } catch (e) {
      this.log(`key facts for course ${c.id} failed`, e);
      return null;
    }
  }

  private async writeOutline(courseId: string) {
    const c = courseRow(courseId);
    if (!c) return;
    const model = modelConfig();
    try {
      const facts = json<CourseFacts>(c.facts) ?? (await this.researchFacts(c));
      const ask: OutlineAsk = { brief: c.brief, lessons: c.lesson_count, facts };
      const messages = outlineMessages(c.topic, c.level, ask);
      const base = { model, schema: outlineReplySchema, maxTokens: 8000, timeoutMs: LONG_TIMEOUT_MS, onUsage: meter(c.id, "outline", model) };
      let { value } = await generateJson({ ...base, messages });
      if ("unclear" in value) {
        db()
          .prepare("update course set status = 'failed', error = ?, updated_at = ? where id = ?")
          .run('That doesn\'t look like a topic to teach. Describe what you want to learn in a few words, for example "three-phase induction motors".', now(), c.id);
        return;
      }
      // The number of lessons asked for: one chance to fix a count that's off; after that the outline stands.
      const count = (o: typeof value) => ("modules" in o ? o.modules.reduce((n, m) => n + m.lessons.length, 0) : 0);
      if (c.lesson_count && count(value) !== c.lesson_count) {
        try {
          const again = await generateJson({
            ...base,
            messages: [...messages, { role: "assistant", content: JSON.stringify(value) }, { role: "user", content: `That outline has ${count(value)} lessons; the learner asked for exactly ${c.lesson_count}. Reply again with only the corrected JSON object, with exactly ${c.lesson_count} lessons in all.` }],
          });
          if (!("unclear" in again.value) && Math.abs(count(again.value) - c.lesson_count) < Math.abs(count(value) - c.lesson_count)) value = again.value;
        } catch {
          // The first outline stands.
        }
      }
      if ("unclear" in value) return;
      const outline: CourseOutline = { ...value, level: c.level };
      const lessons = flatLessons(outline);
      const d = db();
      d.exec("begin immediate");
      try {
        d.prepare("update course set outline = ?, title = ?, description = ?, status = 'ready', error = null, model = ?, updated_at = ? where id = ?").run(toJson(outline), outline.title, outline.description, model.model, now(), c.id);
        d.prepare("delete from lesson where course_id = ?").run(c.id);
        const ins = d.prepare("insert into lesson (id, course_id, ordinal, title, status, created_at, updated_at) values (?, ?, ?, ?, 'pending', ?, ?)");
        lessons.forEach((l, i) => ins.run(randomUUID(), c.id, i, l.title, now(), now()));
        d.exec("commit");
      } catch (e) {
        d.exec("rollback");
        throw e;
      }
    } catch (e) {
      this.log(`outline of course ${courseId} failed`, e);
      db().prepare("update course set status = 'failed', error = ?, updated_at = ? where id = ?").run(errorText(e), now(), courseId);
      return;
    }
    // The first lesson is written straight away; the rest when they're opened, or all at once.
    const first = currentLesson(courseId, 0);
    if (first) {
      db().prepare("update lesson set status = 'generating', updated_at = ? where id = ?").run(now(), first.id);
      await this.writeLesson(courseId, 0);
    }
  }

  /** Web sources for a lesson (none when no provider is set up). Never throws. */
  private async research(lessonId: string, c: CourseRow, outline: CourseOutline, ordinal: number, title: string): Promise<Research> {
    const deps = webDeps();
    if (!webSearchReady(deps)) return NO_RESEARCH;
    setStage(lessonId, "researching");
    const summary = flatLessons(outline)[ordinal]?.summary ?? "";
    const written = await this.searchQueries(c.id, queryMessages({ topic: c.topic, level: LEVEL_TEXT[c.level], title, summary }), researchQueries(c.topic, title, summary));
    // Plus one for the official documentation or standard, which a small model's searches rarely ask for.
    return researchLesson(deps, [...written, officialDocsQuery(c.topic, title)], relevanceWords(c.topic, title));
  }

  /**
   * Write a lesson: the current one when it's waiting or failed, or `versionId`, a new version written beside the
   * current one, which stays until the new one is ready.
   */
  private async writeLesson(courseId: string, ordinal: number, versionId?: string) {
    const c = courseRow(courseId);
    const outline = json<CourseOutline>(c?.outline);
    const cur = currentLesson(courseId, ordinal);
    if (!c || !outline || !cur || (versionId && cur.status !== "ready")) {
      if (versionId) db().prepare("delete from lesson where id = ?").run(versionId);
      return;
    }
    const rowId = versionId ?? cur.id;
    const started = Date.now();
    try {
      const research = await this.research(rowId, c, outline, ordinal, cur.title);
      setStage(rowId, "writing");
      const model = modelConfig();
      const facts = json<CourseFacts>(c.facts);
      const written = await generateJson({
        model,
        messages: lessonMessages({ topic: c.topic, level: c.level, outline, brief: c.brief, facts }, ordinal, "Learning AI", research.sources),
        schema: lessonSchema,
        // A full lesson with its quiz and exercises runs to about 9,000 tokens; room for a model that reasons first too.
        maxTokens: 32000,
        timeoutMs: LONG_TIMEOUT_MS,
        onUsage: meter(c.id, "lesson", model),
      });
      // The outline names the lesson: the writer's own title (a slip, a rewording) doesn't replace it.
      const content: LessonContent = { ...written.value, title: cur.title };
      const sources: LessonSources = { provider: research.provider, queries: research.queries, sources: research.sources.map((s, i) => ({ n: i + 1, title: s.title, url: s.url })), note: research.note };
      setStage(rowId, "videos");
      const yt = await this.findVideos(c, content);
      const d = db();
      d.exec("begin immediate");
      try {
        if (rowId !== cur.id) d.prepare("update lesson set current = 0 where id = ?").run(cur.id);
        d.prepare("update lesson set status = 'ready', current = 1, stage = null, error = null, content = ?, sources = ?, videos = ?, videos_note = ?, model = ?, input_tokens = ?, output_tokens = ?, seconds = ?, updated_at = ? where id = ?").run(
          toJson(content),
          toJson(sources),
          toJson(yt.videos),
          yt.note,
          model.model,
          written.tokens.input,
          written.tokens.output,
          (Date.now() - started) / 1000,
          now(),
          rowId,
        );
        d.exec("commit");
      } catch (e) {
        d.exec("rollback");
        throw e;
      }
    } catch (e) {
      this.log(`lesson ${ordinal + 1} of course ${courseId} failed`, e);
      const why = errorText(e);
      db()
        .prepare("update lesson set status = 'failed', stage = null, error = ?, updated_at = ? where id = ?")
        .run(versionId ? `The new version wasn't saved: ${why}` : why, now(), rowId);
    }
  }

  private videoDeps(): VideoDeps {
    const v = videoSettings();
    const ytDlp = v.ytDlpPath || "yt-dlp";
    return {
      cache: {
        get: (hash) => {
          const r = db().prepare("select results, fetched_at from video_cache where hash = ?").get(hash) as { results: string; fetched_at: number } | undefined;
          return r ? { results: JSON.parse(r.results) as LessonVideo[], fetchedAt: r.fetched_at } : null;
        },
        set: (hash, query, results) => {
          db().prepare("insert into video_cache (hash, query, results, fetched_at) values (?, ?, ?, ?) on conflict (hash) do update set results = excluded.results, fetched_at = excluded.fetched_at").run(hash, query, JSON.stringify(results), Date.now());
        },
      },
      source: resolveVideoSource(v.source, !!v.key, v.source !== "api" && v.source !== "off"),
      key: v.key,
      apiUrl: "https://www.googleapis.com/youtube/v3",
      ytDlp: { run: ytDlpRunner(ytDlp), cookies: null, proxy: null },
    };
  }

  /** Up to seven videos: every confirmed result of the lesson's searches, less what you hid or found unhelpful, picked by one small call. */
  private async findVideos(c: CourseRow, lesson: LessonContent): Promise<VideoOutcome> {
    try {
      const deps = this.videoDeps();
      const queries = lesson.videoQueries.length ? lesson.videoQueries : [`${c.topic} ${lesson.title}`];
      let found = await videoCandidates(deps, queries);
      // "auto" without a key tries yt-dlp; when it isn't installed, say there's no video source rather than an error.
      if (deps.source === "ytdlp" && !videoSettings().key && found.note === "unavailable" && !found.videos.length) found = { videos: [], note: "not_configured" };
      const mine = myRatings(found.videos.map((v) => v.videoId));
      const videos = offerable(found.videos, mine);
      if (!videos.length) return { videos: [], note: found.note };
      const model = fastModelConfig();
      try {
        const { value } = await generateJson({
          model,
          messages: pickMessages({ title: lesson.title, level: LEVEL_TEXT[c.level], objectives: lesson.objectives, candidates: videos, mine }),
          schema: videoPicksSchema,
          maxTokens: 1500,
          attempts: 1,
          timeoutMs: SMALL_TIMEOUT_MS,
          onUsage: meter(c.id, "videos", model),
        });
        return { videos: applyPicks(videos, value.picks) ?? inSearchOrder(videos), note: found.note };
      } catch {
        return { videos: inSearchOrder(videos), note: found.note };
      }
    } catch (e) {
      this.log("videos failed", e);
      return { videos: [], note: "unavailable" };
    }
  }

  private async writeLatest(courseId: string) {
    const c = courseRow(courseId);
    const outline = json<CourseOutline>(c?.outline);
    const prev = json<CourseLatest>(c?.latest);
    if (!c || !outline || prev?.status !== "generating") return;
    const save = (l: Partial<CourseLatest>) => db().prepare("update course set latest = ? where id = ?").run(toJson({ ...prev, ...l }), c.id);
    try {
      const deps = webDeps();
      if (!webSearchReady(deps)) {
        save({ status: "failed", error: "Web search isn't set up. Choose a provider in Settings." });
        return;
      }
      const level = LEVEL_TEXT[c.level];
      const year = new Date().getFullYear();
      const queries = await this.searchQueries(c.id, queryMessages({ topic: c.topic, level, latest: true, year }), latestFallbackQueries(c.topic, year), { recentYear: year });
      const base = { queries, provider: deps.provider };
      let sources: WebResult[];
      try {
        sources = await latestSources(deps, queries, relevanceWords(c.topic));
      } catch (e) {
        save({ status: "failed", error: latestSearchError(e), ...base });
        return;
      }
      if (!sources.length) {
        save({ status: "failed", error: NOTHING_RECENT, ...base });
        return;
      }
      const model = modelConfig();
      const r = await generateJson({
        model,
        messages: latestMessages({ product: "Learning AI", topic: c.topic, level, courseTitle: outline.title, today: now().slice(0, 10), sources }),
        schema: latestReplySchema,
        maxTokens: 4000,
        timeoutMs: LONG_TIMEOUT_MS,
        onUsage: meter(c.id, "latest", model),
      });
      const kept = keepPoints(r.value, sources);
      if (!kept.points.length) {
        save({ status: "failed", error: NO_POINTS, ...base });
        return;
      }
      save({ status: "ready", error: null, points: kept.points, sources: kept.sources, generatedAt: now(), ...base });
    } catch (e) {
      save({ status: "failed", error: errorText(e) });
    }
  }

  /** After a restart: outlines in progress start again; lessons in progress go back to waiting; new versions in progress are marked failed. */
  recover() {
    const d = db();
    d.prepare("update lesson set status = 'pending', stage = null where status = 'generating' and current = 1").run();
    d.prepare("update lesson set status = 'failed', stage = null, error = 'The app restarted while this was being written. Try again.' where status = 'generating' and current = 0").run();
    for (const s of d.prepare("select id from course where status = 'generating'").all() as { id: string }[]) void this.run(s.id, () => this.writeOutline(s.id));
    for (const l of d.prepare("select id, latest from course where json_extract(latest, '$.status') = 'generating'").all() as { id: string; latest: string }[]) {
      d.prepare("update course set latest = ? where id = ?").run(toJson({ ...JSON.parse(l.latest), status: "failed", error: "The app restarted while this was being written. Try again." }), l.id);
    }
  }
}

/** Your own ratings of these videos. */
export function myRatings(ids: string[]): Map<string, MyRating> {
  const out = new Map<string, MyRating>();
  if (!ids.length) return out;
  const rows = getDb()
    .prepare(`select video_id, rating, hidden from video_rating where video_id in (${ids.map(() => "?").join(",")})`)
    .all(...ids) as { video_id: string; rating: MyRating["rating"]; hidden: number }[];
  for (const r of rows) out.set(r.video_id, { rating: r.rating, hidden: !!r.hidden });
  return out;
}

/** The one runner of this server process (kept across hot reloads in development), recovered on first use. */
export function runner(): Runner {
  const g = globalThis as { __learningRunner?: Runner };
  if (!g.__learningRunner) {
    g.__learningRunner = new Runner((m, e) => console.error(`[learning-ai] ${m}`, e instanceof Error ? e.message : (e ?? "")));
    g.__learningRunner.recover();
  }
  return g.__learningRunner;
}

