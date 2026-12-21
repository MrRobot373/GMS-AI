"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  BookmarkCheck,
  BookOpen,
  BookOpenCheck,
  Check,
  CircleAlert,
  CircleCheck,
  CircleX,
  GraduationCap,
  PencilRuler,
  CircleDashed,
  Globe,
  Image as ImageIcon,
  Lightbulb,
  ListChecks,
  Loader2,
  Newspaper,
  ScrollText,
  PlayCircle,
  RefreshCw,
  Sigma,
  Sparkles,
  Target,
  ThumbsDown,
  ThumbsUp,
  X,
  Download,
  FileText,
  Printer,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import type { VideoRating, VideoReason } from "@/engine/schemas";
import { TopBar, TopBarButton, webHref } from "@/components/frame";
import { Equation, MathMarkdown } from "@/components/math-markdown";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Badge, EmptyState, Meter } from "@/components/ui/misc";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/overlay";
import { Skeleton } from "@/components/ui/spinner";
import { domainOf, LEVEL_NAMES, post, put, STAGE_TEXT, useCourse, useLesson, VIDEO_REASONS, WEB_PROVIDER_NAMES, type CourseDetail, type LessonDetail } from "@/lib/client";
import { useT } from "@/lib/t";
import type { LessonRow, LessonVideoView } from "@/server/queries";

type LessonVideo = LessonVideoView;

export default function CoursePageRoute() {
  return (
    <Suspense>
      <CoursePage />
    </Suspense>
  );
}

function CoursePage() {
  const t = useT();
  const { id } = useParams<{ id: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const qc = useQueryClient();
  const course = useCourse(id);
  const c = course.data;
  const fromUrl = search.get("lesson");
  // ?lesson=latest shows the course's Latest developments instead of a lesson, ?lesson=facts its key facts.
  const showLatest = fromUrl === "latest";
  const showFacts = fromUrl === "facts";
  const ordinal = showLatest || showFacts ? null : fromUrl !== null ? Number(fromUrl) : (c?.lastLesson ?? (c?.lessonList.length ? 0 : null));
  const select = (n: number | "latest" | "facts") => router.replace(`/courses/${id}?lesson=${n}`, { scroll: false });
  // Where you were: the course list's Continue opens it.
  useEffect(() => {
    if (ordinal !== null && c?.status === "ready") void fetch(`/api/courses/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ lastLesson: ordinal }) });
  }, [id, ordinal, c?.status]);

  const generateAll = useMutation({
    mutationFn: () => post<{ queued: number }>(`/api/courses/${id}/write-all`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["course", id] });
      toast(t.n(r.queued, "{n} lesson is being written", "{n} lessons are being written"));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const retry = useMutation({ mutationFn: () => post(`/api/courses/${id}/retry`), onSuccess: () => qc.invalidateQueries({ queryKey: ["course", id] }), onError: (e: Error) => toast.error(e.message) });

  if (course.isError) return <EmptyState title={t("Course not found")} action={<Button asChild><Link href="/">{t("Back to your courses")}</Link></Button>} />;

  const done = c?.lessonList.filter((l) => l.completedAt).length ?? 0;
  const waiting = c?.lessonList.filter((l) => l.status === "pending" || l.status === "failed").length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar
        icon={<BookOpenCheck />}
        leading={
          <Link href="/" aria-label={t("Back to your courses")} className="rounded-md p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg">
            <ArrowLeft className="size-4" />
          </Link>
        }
        title={c?.title ?? t("Course")}
        actions={
          c?.status === "ready" ? (
            <>
              {waiting > 0 && (
                <TopBarButton onClick={() => generateAll.mutate()} disabled={generateAll.isPending}>
                  <Sparkles /> {t("Write the remaining lessons")}
                </TopBarButton>
              )}
              <ExportMenu id={id} written={c.lessons.written} />
            </>
          ) : undefined
        }
      />
      <div className="flex min-h-0 flex-1">
        {/* Outline */}
        <aside className="hidden w-72 shrink-0 overflow-y-auto border-r border-border bg-bg-subtle/40 lg:block">
          <div className="p-4">
            {!c ? (
              <div className="space-y-2">
                {[0, 1, 2, 3, 4].map((i) => (
                  <Skeleton key={i} className="h-6" />
                ))}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-1.5">
                  <Badge>{t(LEVEL_NAMES[c.level])}</Badge>
                  {c.tags.map((x) => (
                    <Badge key={x}>#{x}</Badge>
                  ))}
                </div>
                {c.lessonList.length > 0 && (
                  <div className="mt-4">
                    <div className="mb-1.5 text-[12px] text-fg-subtle">{t("{done} of {total} complete", { done, total: c.lessonList.length })}</div>
                    <Meter value={done / c.lessonList.length} />
                  </div>
                )}
                {c.status === "ready" && c.facts && <FactsOutlineItem c={c} active={showFacts} onClick={() => select("facts")} />}
                {c.status === "ready" && <LatestOutlineItem c={c} active={showLatest} onClick={() => select("latest")} />}
                <nav className="mt-5 space-y-5" aria-label={t("Course outline")}>
                  {c.modules.map((m, mi) => (
                    <div key={mi}>
                      <div className="mb-1.5 text-[11.5px] font-medium tracking-wide text-fg-subtle uppercase">
                        {mi + 1}. {m.title}
                      </div>
                      <div className="space-y-px">
                        {m.lessons.map((l) => (
                          <OutlineItem key={l.ordinal} l={l} active={l.ordinal === ordinal} onClick={() => select(l.ordinal)} />
                        ))}
                      </div>
                    </div>
                  ))}
                </nav>
              </>
            )}
          </div>
        </aside>

        {/* Lesson */}
        <div className="min-h-0 flex-1 overflow-y-auto" id="lesson-scroll">
          {!c ? (
            <div className="mx-auto max-w-3xl space-y-4 px-6 py-10">
              <Skeleton className="h-9 w-2/3" />
              <Skeleton className="h-40" />
            </div>
          ) : c.status === "generating" ? (
            <EmptyState icon={<Loader2 className="size-5 animate-spin" />} title={t("Researching the topic and writing the course outline…")} description={t("This takes a few minutes with a large model. You can leave this page: it carries on.")} />
          ) : c.status === "failed" ? (
            <EmptyState
              icon={<CircleAlert className="size-5" />}
              title={t("The outline couldn't be written")}
              description={c.error ?? undefined}
              action={<Button onClick={() => retry.mutate()} loading={retry.isPending}><RefreshCw className="size-3.5" /> {t("Try again")}</Button>}
            />
          ) : showLatest || showFacts || ordinal !== null ? (
            <>
              {/* On narrow screens the outline is a picker. */}
              <div className="border-b border-border p-3 lg:hidden">
                <select
                  value={showLatest ? "latest" : showFacts ? "facts" : (ordinal ?? 0)}
                  onChange={(e) => select(e.target.value === "latest" || e.target.value === "facts" ? e.target.value : Number(e.target.value))}
                  aria-label={t("Lesson")}
                  className="h-9 w-full rounded-lg border border-border bg-surface px-3 text-[13px]"
                >
                  {c.facts && <option value="facts">{t("Key facts")}</option>}
                  <option value="latest">{t("Latest developments")}</option>
                  {c.lessonList.map((l) => (
                    <option key={l.ordinal} value={l.ordinal}>
                      {l.ordinal + 1}. {l.title}
                    </option>
                  ))}
                </select>
              </div>
              {showFacts && c.facts ? <FactsView c={c} /> : showLatest || ordinal === null ? <LatestView key={c.id} c={c} /> : <LessonReader courseId={id} ordinal={ordinal} total={c.lessonList.length} onGo={select} />}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** The outline's way into the course's key facts. */
function FactsOutlineItem({ c, active, onClick }: { c: CourseDetail; active: boolean; onClick: () => void }) {
  const t = useT();
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "mt-4 flex w-full items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left text-[13px] transition-colors",
        active ? "bg-surface-2 text-fg" : "bg-surface text-fg-muted hover:bg-surface-2/60 hover:text-fg",
      )}
    >
      <ScrollText className="size-3.5 shrink-0 text-fg-subtle" />
      <span className="min-w-0 flex-1">{t("Key facts")}</span>
      <span className="text-[11.5px] text-fg-subtle">{c.facts?.facts.length ?? 0}</span>
    </button>
  );
}

/**
 * The course's key facts: what reliable sources say about the topic, researched before the outline;
 * every lesson is written (and checked) to agree with them. A quick reference, with its sources.
 */
function FactsView({ c }: { c: CourseDetail }) {
  const t = useT();
  const f = c.facts!;
  const cite = (ns: number[]) => (
    <span className="ml-1.5 inline-flex flex-wrap gap-1 align-baseline text-[11.5px]">
      {ns.map((n) => {
        const s = f.sources.find((x) => x.n === n);
        const href = webHref(s?.url);
        return href ? (
          <a key={n} href={href} target="_blank" rel="noopener noreferrer" title={s?.title} className="rounded bg-surface-2 px-1 text-fg-subtle underline-offset-2 hover:text-fg hover:underline">
            {domainOf(href)}
          </a>
        ) : null;
      })}
    </span>
  );
  return (
    <article className="mx-auto max-w-3xl px-6 py-8 sm:px-10">
      <header>
        <h1 className="font-serif text-[30px] leading-tight tracking-[-0.02em] text-fg">{t("Key facts")}</h1>
        <p className="mt-1 text-[13px] text-fg-subtle">{t("What reliable sources say about {topic}, researched before this course was designed. Every lesson is written to agree with these.", { topic: c.topic })}</p>
      </header>
      <ol className="mt-6 space-y-2.5 text-[13.5px] leading-relaxed">
        {f.facts.map((x, i) => (
          <li key={i} className="flex gap-2.5">
            <span className="w-5 shrink-0 text-right text-fg-subtle">{i + 1}.</span>
            <span className="min-w-0 text-fg">
              {x.fact}
              {cite(x.sources)}
            </span>
          </li>
        ))}
      </ol>
      {f.misconceptions.length > 0 && (
        <section className="mt-8 border-t border-border pt-6">
          <h2 className={subhead}>{t("Common misconceptions")}</h2>
          <ul className="space-y-3 text-[13px] leading-relaxed">
            {f.misconceptions.map((m, i) => (
              <li key={i} className="rounded-lg border border-border bg-surface p-3">
                <p className="flex gap-2 text-fg-muted">
                  <X className="mt-0.5 size-3.5 shrink-0 text-danger" aria-label={t("Wrong")} /> <span>{m.wrong}</span>
                </p>
                <p className="mt-1.5 flex gap-2 text-fg">
                  <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-label={t("Right")} />
                  <span>
                    {m.right}
                    {cite(m.sources)}
                  </span>
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="mt-8 text-[12px] text-fg-subtle">
        {t("Gathered from web pages by AI on {date}. Open a source before you rely on a fact.", { date: t.date(f.generatedAt, { day: "numeric", month: "long", year: "numeric" }) })}
      </p>
    </article>
  );
}

/** The outline's way into Latest developments, with how many points it has (or that it's being written). */
function LatestOutlineItem({ c, active, onClick }: { c: CourseDetail; active: boolean; onClick: () => void }) {
  const t = useT();
  const n = c.latest?.points.length ?? 0;
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "mt-4 flex w-full items-center gap-2 rounded-md border border-border px-2 py-1.5 text-left text-[13px] transition-colors",
        active ? "bg-surface-2 text-fg" : "bg-surface text-fg-muted hover:bg-surface-2/60 hover:text-fg",
      )}
    >
      <Newspaper className="size-3.5 shrink-0 text-fg-subtle" />
      <span className="min-w-0 flex-1">{t("Latest developments")}</span>
      {c.latest?.status === "generating" ? <Loader2 className="size-3.5 animate-spin text-fg-subtle" /> : n > 0 ? <span className="text-[11.5px] text-fg-subtle">{n}</span> : null}
    </button>
  );
}

/**
 * What's new in the course's field, from web pages of about the past year: written the first time
 * it's opened, refreshed on request; the earlier points stay on show while new ones are written.
 */
function LatestView({ c }: { c: CourseDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const l = c.latest;
  const asked = useRef(false);
  const refresh = useMutation({
    mutationFn: () => post<{ status: string }>(`/api/courses/${c.id}/latest`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["course", c.id] }),
    onError: (e: Error) => toast.error(e.message),
  });
  useEffect(() => {
    if (!l && !asked.current) {
      asked.current = true;
      refresh.mutate();
    }
  }, [l, refresh]);
  const busy = l?.status === "generating" || refresh.isPending;
  const points = l?.points ?? [];
  const sourceOf = (n: number) => l?.sources.find((s) => s.n === n);

  return (
    <article className="mx-auto max-w-3xl px-6 py-8 sm:px-10" aria-busy={busy}>
      <header>
        <h1 className="font-serif text-[30px] leading-tight tracking-[-0.02em] text-fg">{t("Latest developments")}</h1>
        <p className="mt-1 text-[13px] text-fg-subtle">{t("What's new in {topic}, from web pages of about the past year. Each point names its sources.", { topic: c.topic })}</p>
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12px] text-fg-subtle">
          <Button size="sm" variant="outline" onClick={() => refresh.mutate()} disabled={busy}>
            <RefreshCw className={cn("size-3.5", busy && "animate-spin")} /> {busy ? t("Searching…") : t("Refresh")}
          </Button>
          {l?.generatedAt && <span>{t("Updated {date}", { date: t.date(l.generatedAt, { day: "numeric", month: "long", year: "numeric" }) })}</span>}
        </div>
      </header>

      {l?.status === "failed" && l.error && (
        <p role="status" className="mt-5 flex items-start gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-[12.5px] text-warning">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {l.error}
        </p>
      )}

      {busy && !points.length ? (
        <div className="mt-10">
          <EmptyState icon={<Loader2 className="size-5 animate-spin" />} title={t("Searching the past year's web pages…")} description={t("This takes a minute or two. You can read a lesson meanwhile.")} />
        </div>
      ) : points.length > 0 ? (
        <>
          <ol className="mt-6 space-y-3">
            {points.map((p, i) => (
              <li key={i} className="rounded-xl border border-border bg-surface p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <h2 className="min-w-0 flex-1 text-[14.5px] font-medium text-fg">{p.headline}</h2>
                  {p.date && <Badge>{p.date}</Badge>}
                </div>
                {p.detail && <p className="mt-1.5 text-[13px] leading-relaxed text-fg-muted">{p.detail}</p>}
                <div className="mt-2.5 flex flex-wrap gap-1.5 text-[12px]">
                  {p.sources.map((n) => {
                    const href = webHref(sourceOf(n)?.url);
                    return href ? (
                      <a key={n} href={href} target="_blank" rel="noopener noreferrer" title={sourceOf(n)?.title} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-fg-muted underline-offset-2 hover:text-fg hover:underline">
                        [{n}] {domainOf(href)}
                      </a>
                    ) : null;
                  })}
                </div>
              </li>
            ))}
          </ol>
          <section className="mt-8 border-t border-border pt-6 text-[13px]">
            <h3 className={subhead}>{t("Sources")}</h3>
            <ol className="space-y-1">
              {l!.sources.map((s) => {
                const href = webHref(s.url);
                return (
                  <li key={s.n} className="flex gap-2">
                    <span className="shrink-0 text-fg-subtle">[{s.n}]</span>
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0 text-fg underline-offset-2 hover:underline">
                        {s.title} <span className="text-fg-subtle">· {domainOf(href)}{s.published ? ` · ${s.published}` : ""}</span>
                      </a>
                    ) : (
                      <span className="min-w-0 text-fg">{s.title}</span>
                    )}
                  </li>
                );
              })}
            </ol>
            <p className="mt-3 text-[12px] text-fg-subtle">{t("Gathered from web pages by AI. Open a source before you rely on a point.")}</p>
          </section>
        </>
      ) : null}
    </article>
  );
}

function OutlineItem({ l, active, onClick }: { l: LessonRow; active: boolean; onClick: () => void }) {
  const icon =
    l.status === "generating" ? (
      <Loader2 className="size-3.5 animate-spin text-fg-subtle" />
    ) : l.status === "failed" ? (
      <CircleAlert className="size-3.5 text-danger" />
    ) : l.completedAt ? (
      <Check className="size-3.5 text-success" />
    ) : l.status === "ready" ? (
      <BookOpen className="size-3.5 text-fg-subtle" />
    ) : (
      <CircleDashed className="size-3.5 text-fg-subtle/60" />
    );
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-[13px] transition-colors",
        active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface-2/60 hover:text-fg",
      )}
    >
      <span className="mt-0.5 shrink-0">{icon}</span>
      <span className="min-w-0 flex-1">{l.title}</span>
      {l.bookmarkedAt && <Bookmark className="mt-0.5 size-3 shrink-0 text-fg-subtle" />}
    </button>
  );
}

function Part({ n, icon, title, children }: { n: number; icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <section className="border-t border-border pt-6" aria-labelledby={`part-${n}`}>
      <h2 id={`part-${n}`} className="mb-3 flex items-center gap-2 text-[15px] font-medium text-fg">
        <span className="flex size-6 items-center justify-center rounded-md bg-surface-2 text-fg-muted [&>svg]:size-3.5">{icon}</span>
        {title}
      </h2>
      {children}
    </section>
  );
}

const fmtDuration = (s?: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");

function LessonReader({ courseId, ordinal, total, onGo }: { courseId: string; ordinal: number; total: number; onGo: (n: number) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const [version, setVersion] = useState<number | null>(null);
  const lesson = useLesson(courseId, ordinal, version);
  const l = lesson.data;
  const asked = useRef<string>("");
  useEffect(() => setVersion(null), [ordinal]);
  // Braces: newer browsers' scrollTo returns a promise, which React would take for a clean-up function.
  useEffect(() => {
    document.getElementById("lesson-scroll")?.scrollTo({ top: 0 });
  }, [ordinal]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["lesson", courseId, ordinal] });
    qc.invalidateQueries({ queryKey: ["course", courseId] });
    qc.invalidateQueries({ queryKey: ["courses"] });
  };
  const generate = useMutation({ mutationFn: () => post(`/api/courses/${courseId}/lessons/${ordinal}/generate`), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const regenerate = useMutation({ mutationFn: () => post(`/api/courses/${courseId}/lessons/${ordinal}/regenerate`), onSuccess: () => { refresh(); toast(t("A new version is being written. This one stays until it's ready.")); }, onError: (e: Error) => toast.error(e.message) });
  const restore = useMutation({ mutationFn: (v: number) => post(`/api/courses/${courseId}/lessons/${ordinal}/restore`, { version: v }), onSuccess: () => { setVersion(null); refresh(); } });
  const state = useMutation({
    mutationFn: (body: { completed?: boolean; bookmarked?: boolean; note?: string | null; quiz?: { score: number; total: number } }) => put(`/api/courses/${courseId}/lessons/${ordinal}/state`, body),
    onSuccess: refresh,
    onError: (e: Error) => toast.error(e.message),
  });

  // A lesson nobody has written yet is written when it's first opened.
  const key = `${courseId}:${ordinal}`;
  useEffect(() => {
    if (l && l.status === "pending" && l.current && asked.current !== key) {
      asked.current = key;
      generate.mutate();
    }
  }, [l, key, generate]);

  if (lesson.isLoading || !l) {
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-6 py-10">
        <Skeleton className="h-9 w-2/3" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  const busy = l.status === "generating" || l.status === "pending";
  const newer = l.versions.find((v) => v.status === "generating");
  // The last try at a new version failed (a check that didn't finish, say): why, until another is made.
  const latest = l.versions.at(-1);
  const lastFailed = !newer && l.current && latest && !latest.current && latest.status === "failed" && latest.error ? latest : null;

  return (
    <article className="mx-auto max-w-3xl px-6 py-8 sm:px-10" aria-busy={busy}>
      <div className="flex flex-wrap items-center gap-2 text-[12px] text-fg-subtle">
        <span>{t("Lesson {n} of {total}", { n: ordinal + 1, total })}</span>
        {l.versions.length > 1 && (
          <select
            value={l.version}
            onChange={(e) => setVersion(Number(e.target.value))}
            aria-label={t("Version")}
            className="h-6 rounded-md border border-border bg-surface px-1.5 text-[12px]"
          >
            {l.versions.filter((v) => v.status === "ready").map((v) => (
              <option key={v.version} value={v.version}>
                {t("Version {v}", { v: v.version })}{v.current ? ` · ${t("shown")}` : ""}
              </option>
            ))}
          </select>
        )}
        {!l.current && l.status === "ready" && (
          <Button size="sm" variant="outline" onClick={() => restore.mutate(l.version)} loading={restore.isPending}>
            {t("Show this version")}
          </Button>
        )}
        {newer && (
          <span className="flex items-center gap-1">
            <Loader2 className="size-3 animate-spin" /> {t("A new version is being written")}
            {newer.stage ? ` · ${t(STAGE_TEXT[newer.stage])}` : ""}
          </span>
        )}
        {lastFailed && (
          <span className="flex items-center gap-1 text-warning" role="status">
            <CircleAlert className="size-3 shrink-0" aria-hidden /> {lastFailed.error}
          </span>
        )}
      </div>

      {busy ? (
        <div className="mt-10">
          <EmptyState
            icon={<Loader2 className="size-5 animate-spin" />}
            title={l.stage ? t(STAGE_TEXT[l.stage]) : t("Writing this lesson…")}
            description={t("It's saved when it's done, so you only wait once.")}
          />
        </div>
      ) : l.status === "failed" ? (
        <div className="mt-10">
          <EmptyState
            icon={<CircleAlert className="size-5" />}
            title={t("This lesson couldn't be written")}
            description={l.error ?? undefined}
            action={<Button onClick={() => generate.mutate()} loading={generate.isPending}><RefreshCw className="size-3.5" /> {t("Try again")}</Button>}
          />
        </div>
      ) : l.content ? (
        <LessonBody l={l} courseId={courseId} onQuizDone={(score, total) => state.mutate({ quiz: { score, total } })} />
      ) : null}

      {/* 10. Save, bookmark, mark complete */}
      {l.status === "ready" && (
        <footer className="mt-10 space-y-4 border-t border-border pt-6">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant={l.state?.completedAt ? "secondary" : "primary"} onClick={() => state.mutate({ completed: !l.state?.completedAt })}>
              <Check className="size-3.5" /> {l.state?.completedAt ? t("Completed") : t("Mark complete")}
            </Button>
            <Button onClick={() => state.mutate({ bookmarked: !l.state?.bookmarkedAt })} aria-pressed={!!l.state?.bookmarkedAt}>
              {l.state?.bookmarkedAt ? <BookmarkCheck className="size-3.5" /> : <Bookmark className="size-3.5" />} {l.state?.bookmarkedAt ? t("Bookmarked") : t("Bookmark")}
            </Button>
            <Button variant="ghost" onClick={() => regenerate.mutate()} loading={regenerate.isPending} disabled={!!newer}>
              <RefreshCw className="size-3.5" /> {t("Write a new version")}
            </Button>
          </div>
          <NoteBox key={`${l.ordinal}-${l.version}-note`} initial={l.state?.note ?? ""} onSave={(note) => state.mutate({ note: note || null })} />
          <div className="flex justify-between">
            <Button variant="ghost" disabled={ordinal === 0} onClick={() => onGo(ordinal - 1)}>
              <ArrowLeft className="size-3.5" /> {t("Previous")}
            </Button>
            <Button variant="ghost" disabled={ordinal >= total - 1} onClick={() => onGo(ordinal + 1)}>
              {t("Next")} <ArrowRight className="size-3.5" />
            </Button>
          </div>
        </footer>
      )}
    </article>
  );
}

function NoteBox({ initial, onSave }: { initial: string; onSave: (s: string) => void }) {
  const t = useT();
  const [v, setV] = useState(initial);
  return (
    <label className="block">
      <span className="mb-1 block text-[12.5px] font-medium text-fg-muted">{t("Your notes")}</span>
      <textarea
        value={v}
        onChange={(e) => setV(e.target.value)}
        onBlur={() => v !== initial && onSave(v)}
        rows={2}
        maxLength={4000}
        placeholder={t("Only you see these. Saved when you click away.")}
        className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-[13px] outline-none placeholder:text-fg-subtle focus:border-border-strong"
      />
    </label>
  );
}

function LessonBody({ l, courseId, onQuizDone }: { l: LessonDetail; courseId: string; onQuizDone: (score: number, total: number) => void }) {
  const t = useT();
  const productName = "Learning AI";
  const c = l.content!;
  return (
    <div className="mt-3 space-y-8">
      {/* 1. Title and objectives */}
      <header>
        <h1 className="font-serif text-[30px] leading-tight tracking-[-0.02em] text-fg">{c.title}</h1>
        <WrittenFrom l={l} />
        <div className="mt-4 rounded-xl border border-border bg-surface p-4">
          <div className="mb-2 flex items-center gap-2 text-[13px] font-medium text-fg">
            <Target className="size-4 text-fg-subtle" /> {t("You'll be able to")}
          </div>
          <ul className="list-disc space-y-1 pl-5 text-[13.5px] text-fg-muted">
            {c.objectives.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ul>
        </div>
      </header>

      {/* 2. Prerequisites and theory */}
      <Part n={2} icon={<BookOpen />} title={t("Prerequisites and theory")}>
        {c.prerequisites.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {c.prerequisites.map((p, i) => (
              <Badge key={i}>{p}</Badge>
            ))}
          </div>
        )}
        <MathMarkdown content={c.theory} />
      </Part>

      {/* 3. Explanation */}
      <Part n={3} icon={<Lightbulb />} title={t("Explanation")}>
        <MathMarkdown content={c.explanation} />
      </Part>

      {/* 4. Equations, units, symbols, validity */}
      {c.equations.length > 0 && (
        <Part n={4} icon={<Sigma />} title={t("Equations and units")}>
          <div className="space-y-3">
            {c.equations.map((e, i) => (
              <div key={i} className="rounded-xl border border-border bg-surface p-4">
                <div className="mb-2 text-[13px] font-medium text-fg">{e.name}</div>
                <Equation latex={e.latex} expression={e.expression} />
                {e.symbols.length > 0 && (
                  <table className="mt-3 w-full text-[12.5px]">
                    <thead>
                      <tr className="text-left text-fg-subtle">
                        <th className="py-1 pr-3 font-normal">{t("Symbol")}</th>
                        <th className="py-1 pr-3 font-normal">{t("Meaning")}</th>
                        <th className="py-1 font-normal">{t("Unit")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {e.symbols.map((s, j) => (
                        <tr key={j} className="border-t border-border">
                          <td className="py-1 pr-3 font-mono text-fg">{s.symbol}</td>
                          <td className="py-1 pr-3 text-fg-muted">{s.meaning}</td>
                          <td className="py-1 font-mono text-fg-muted">{s.unit || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <p className="mt-3 rounded-lg bg-warning-soft px-3 py-2 text-[12.5px] text-warning">
                  <span className="font-medium">{t("Applies when:")}</span> {e.validity}
                </p>
              </div>
            ))}
          </div>
        </Part>
      )}

      {/* 5. Worked example */}
      <Part n={5} icon={<ListChecks />} title={t("Worked example")}>
        <div className="rounded-xl border border-border bg-surface p-4">
          <MathMarkdown content={c.workedExample.problem} />
          {c.workedExample.given.length > 0 && (
            <div className="mt-3">
              <div className="text-[12px] font-medium text-fg-subtle uppercase">{t("Given")}</div>
              <ul className="mt-1 list-disc space-y-0.5 pl-5 text-[13px] text-fg-muted">
                {c.workedExample.given.map((g, i) => (
                  <li key={i}>
                    <MathMarkdown content={g} className="inline" />
                  </li>
                ))}
              </ul>
            </div>
          )}
          <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-[13.5px]">
            {c.workedExample.steps.map((s, i) => (
              <li key={i}>
                <MathMarkdown content={s} />
              </li>
            ))}
          </ol>
          <div className="mt-3 rounded-lg bg-success-soft px-3 py-2 text-[13.5px] text-success">
            <span className="font-medium">{t("Answer:")}</span> <MathMarkdown content={c.workedExample.answer} className="inline" />
          </div>
        </div>
      </Part>

      {/* 6. Practice: the learner's own problems, solutions hidden until asked for */}
      {(c.exercises?.length ?? 0) > 0 && (
        <Part n={6} icon={<PencilRuler />} title={t("Practice exercises")}>
          <div className="space-y-3">
            {c.exercises!.map((x, i) => (
              <Exercise key={i} n={i + 1} x={x} />
            ))}
          </div>
        </Part>
      )}

      {/* 7. Diagrams: only real, referenced figures */}
      {c.diagrams.length > 0 && (
        <Part n={7} icon={<ImageIcon />} title={t("Diagrams to look at")}>
          <p className="mb-3 text-[12.5px] text-fg-subtle">{t("{productName} doesn't draw made-up figures. These are published figures worth finding.", { productName })}</p>
          <div className="space-y-2">
            {c.diagrams.map((d, i) => (
              <div key={i} className="rounded-xl border border-border bg-surface p-4">
                <div className="text-[13.5px] font-medium text-fg">{d.title}</div>
                <p className="mt-1 text-[13px] text-fg-muted">{d.description}</p>
                <p className="mt-2 text-[12.5px] text-fg-subtle">
                  {t("Find it in:")} {d.reference}
                </p>
              </div>
            ))}
          </div>
        </Part>
      )}

      {/* 7. Common mistakes */}
      <Part n={8} icon={<AlertTriangle />} title={t("Common mistakes")}>
        <ul className="space-y-1.5 text-[13.5px]">
          {c.commonMistakes.map((m, i) => (
            <li key={i} className="flex gap-2">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
              <MathMarkdown content={m} />
            </li>
          ))}
        </ul>
      </Part>

      {/* 8. Videos (YouTube search: yt-dlp or the Data API) and references */}
      <Part n={9} icon={<PlayCircle />} title={t("Videos and references")}>
        {l.videos && l.videos.length > 0 ? (
          <LessonVideos courseId={courseId} ordinal={l.ordinal} videos={l.videos} />
        ) : (
          <p className="text-[13px] text-fg-subtle">
            {l.videosNote === "not_configured"
              ? t("No video source is set up: add a YouTube key in Settings (or install yt-dlp).")
              : l.videosNote === "blocked"
                ? t("YouTube asked this computer to sign in, so no videos were added. A YouTube API key in Settings avoids this.")
                : l.videosNote === "quota"
                ? t("YouTube's daily quota is used up. Videos are added again tomorrow when you open the lesson.")
                : l.videosNote === "unavailable"
                  ? t("YouTube couldn't be reached when this lesson was written.")
                  : t("No suitable videos were found.")}
          </p>
        )}
        {c.references.length > 0 && (
          <ul className="mt-4 space-y-1.5 text-[13px]">
            {c.references.map((r, i) => (
              <li key={i} className="flex gap-2">
                <Badge className="shrink-0">{r.kind}</Badge>
                <span className="text-fg">
                  {r.title}
                  {r.author ? <span className="text-fg-muted"> · {r.author}</span> : null}
                  {r.note ? <span className="text-fg-subtle"> · {r.note}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-[12px] text-fg-subtle">{t("References are suggested by the model: check them before you rely on them.")}</p>
      </Part>

      {/* 9. Takeaways */}
      <Part n={10} icon={<Check />} title={t("Takeaways")}>
        <ul className="space-y-1.5 text-[13.5px]">
          {c.takeaways.map((k, i) => (
            <li key={i} className="flex gap-2">
              <Check className="mt-0.5 size-3.5 shrink-0 text-success" />
              <MathMarkdown content={k} />
            </li>
          ))}
        </ul>
      </Part>

      {/* 11. Quiz: marked here, the best score kept */}
      {(c.quiz?.length ?? 0) > 0 && (
        <Part n={11} icon={<GraduationCap />} title={t("Quiz")}>
          <Quiz key={`${l.ordinal}-${l.version}-quiz`} questions={c.quiz!} best={l.state?.quizBest ?? null} bestOf={l.state?.quizTotal ?? null} onDone={onQuizDone} />
        </Part>
      )}

      <LessonSourcesList l={l} />
    </div>
  );
}

/** One practice problem: the hint and the worked solution are shown when asked for. */
function Exercise({ n, x }: { n: number; x: { problem: string; hint: string; solution: string } }) {
  const t = useT();
  const [show, setShow] = useState<"none" | "hint" | "solution">("none");
  return (
    <div className="rounded-xl border border-border bg-surface p-4">
      <div className="mb-1 text-[12px] font-medium text-fg-subtle uppercase">{t("Exercise {n}", { n })}</div>
      <MathMarkdown content={x.problem} />
      <div className="mt-3 flex flex-wrap gap-2">
        {x.hint && show === "none" && (
          <Button size="sm" variant="outline" onClick={() => setShow("hint")}>
            <Lightbulb className="size-3.5" /> {t("Show a hint")}
          </Button>
        )}
        {show !== "solution" && (
          <Button size="sm" variant="ghost" onClick={() => setShow("solution")}>
            {t("Show the solution")}
          </Button>
        )}
      </div>
      {show !== "none" && x.hint && (
        <div className="mt-3 rounded-lg bg-bg-subtle px-3 py-2 text-[13px] text-fg-muted">
          <span className="font-medium">{t("Hint:")}</span> <MathMarkdown content={x.hint} className="inline" />
        </div>
      )}
      {show === "solution" && (
        <div className="mt-3 rounded-lg border border-success/30 bg-success-soft/40 px-3 py-2">
          <div className="mb-1 text-[12px] font-medium text-success uppercase">{t("Solution")}</div>
          <MathMarkdown content={x.solution} />
        </div>
      )}
    </div>
  );
}

/** The lesson's quiz: pick an answer for each question, then see the score and why each answer is right. */
function Quiz({ questions, best, bestOf, onDone }: { questions: { question: string; options: string[]; answer: number; why: string }[]; best: number | null; bestOf: number | null; onDone: (score: number, total: number) => void }) {
  const t = useT();
  const [picked, setPicked] = useState<(number | null)[]>(() => questions.map(() => null));
  const [marked, setMarked] = useState(false);
  const score = useMemo(() => picked.filter((p, i) => p === questions[i]!.answer).length, [picked, questions]);
  const all = picked.every((p) => p !== null);
  return (
    <div className="space-y-4">
      {best !== null && bestOf !== null && <p className="text-[12.5px] text-fg-subtle">{t("Your best score: {score} of {total}", { score: best, total: bestOf })}</p>}
      {questions.map((q, i) => (
        <fieldset key={i} className="rounded-xl border border-border bg-surface p-4">
          <legend className="sr-only">{t("Question {n}", { n: i + 1 })}</legend>
          <div className="flex gap-2 text-[13.5px] font-medium text-fg">
            <span className="text-fg-subtle">{i + 1}.</span> <MathMarkdown content={q.question} />
          </div>
          <div className="mt-2 space-y-1.5">
            {q.options.map((o, j) => {
              const chosen = picked[i] === j;
              const right = marked && j === q.answer;
              const wrong = marked && chosen && j !== q.answer;
              return (
                <label
                  key={j}
                  className={cn(
                    "flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-[13px]",
                    right ? "border-success/50 bg-success-soft/50" : wrong ? "border-danger/50 bg-danger-soft/50" : chosen ? "border-border-strong bg-surface-2" : "border-border hover:bg-surface-2",
                    marked && "cursor-default",
                  )}
                >
                  <input type="radio" name={`q${i}`} className="mt-1" checked={chosen} disabled={marked} onChange={() => setPicked((p) => p.map((x, k) => (k === i ? j : x)))} />
                  <MathMarkdown content={o} className="inline" />
                  {right && <CircleCheck className="ml-auto size-4 shrink-0 text-success" aria-label={t("Right answer")} />}
                  {wrong && <CircleX className="ml-auto size-4 shrink-0 text-danger" aria-label={t("Your answer, wrong")} />}
                </label>
              );
            })}
          </div>
          {marked && (
            <div className="mt-2 rounded-lg bg-bg-subtle px-3 py-2 text-[12.5px] text-fg-muted">
              <MathMarkdown content={q.why} />
            </div>
          )}
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        {!marked ? (
          <Button
            disabled={!all}
            onClick={() => {
              setMarked(true);
              onDone(score, questions.length);
            }}
          >
            <Check className="size-3.5" /> {t("Check my answers")}
          </Button>
        ) : (
          <>
            <span className={cn("text-[14px] font-medium", score === questions.length ? "text-success" : "text-fg")} role="status">
              {t("You scored {score} of {total}", { score, total: questions.length })}
            </span>
            <Button
              variant="outline"
              onClick={() => {
                setPicked(questions.map(() => null));
                setMarked(false);
              }}
            >
              <RefreshCw className="size-3.5" /> {t("Try again")}
            </Button>
          </>
        )}
        {!marked && !all && <span className="text-[12px] text-fg-subtle">{t("Answer every question to check your answers.")}</span>}
      </div>
    </div>
  );
}

type Rated = { myRating: VideoRating | null; myReason: VideoReason | null };

function LessonVideos({ courseId, ordinal, videos }: { courseId: string; ordinal: number; videos: LessonVideo[] }) {
  const t = useT();
  const qc = useQueryClient();
  const rate = useMutation({
    mutationFn: (b: { videoId: string; title: string; channel: string; rating: VideoRating | null; reason?: VideoReason | null }) =>
      put(`/api/videos/${encodeURIComponent(b.videoId)}`, { rating: b.rating, reason: b.reason ?? null, title: b.title, channel: b.channel }),
    // One rating per video: every cached version of this lesson shows it.
    onSuccess: (_r, b) => {
      const r: Rated = { myRating: b.rating, myReason: b.rating === "down" ? (b.reason ?? null) : null };
      qc.setQueriesData<LessonDetail>({ queryKey: ["lesson", courseId, ordinal] }, (old) => (old?.videos ? { ...old, videos: old.videos.map((v) => (v.videoId === b.videoId ? { ...v, ...r } : v)) } : old));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {videos.map((v) => (
          <VideoCard key={v.videoId} v={v} busy={rate.isPending && rate.variables?.videoId === v.videoId} onRate={(rating, reason) => rate.mutate({ videoId: v.videoId, title: v.title, channel: v.channel, rating, reason })} />
        ))}
      </div>
      <p className="mt-2 text-[12px] text-fg-subtle">{t("Your ratings steer the videos picked for your next lessons; one you mark Not helpful is never offered again.")}</p>
    </>
  );
}

const chip = (on: boolean) =>
  cn(
    "inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-[11.5px] transition-colors aria-disabled:opacity-50 [&_svg]:size-3",
    on ? "border-accent-line bg-accent-soft text-accent-text" : "border-border text-fg-muted hover:bg-surface-2 hover:text-fg",
  );

function VideoCard({ v, busy, onRate }: { v: LessonVideo; busy: boolean; onRate: (rating: VideoRating | null, reason?: VideoReason | null) => void }) {
  const t = useT();
  const folded = v.myRating === "down";
  // Not helpful folds the card and Undo unfolds it, taking the pressed button away: focus goes to
  // the one in its place (Undo, or Not helpful again), not back to the top of the page.
  const undoRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    (folded ? undoRef : downRef).current?.focus();
  }, [folded]);
  // Busy buttons stay focusable (aria-disabled, not disabled), so focus isn't dropped while a rating saves.
  const rate = (rating: VideoRating | null, reason?: VideoReason | null) => {
    if (busy) return;
    refocus.current = folded ? rating === null : rating === "down";
    onRate(rating, reason);
  };
  // Not helpful: folded away, with Undo and an optional reason.
  if (folded) {
    return (
      <div className="rounded-xl border border-border bg-surface p-3" data-testid="video-not-helpful">
        <div className="flex flex-wrap items-center gap-x-1.5 text-[12.5px] text-fg-muted">
          <ThumbsDown className="size-3.5" aria-hidden />
          <span>{t("You marked this not helpful")}</span>
          <span aria-hidden>·</span>
          <button
            ref={undoRef}
            type="button"
            onClick={() => rate(null)}
            aria-disabled={busy || undefined}
            aria-label={t("Undo Not helpful for {title}", { title: v.title })}
            className="text-fg underline-offset-2 hover:underline aria-disabled:opacity-50"
          >
            {t("Undo")}
          </button>
        </div>
        <div className="mt-0.5 truncate text-[12px] text-fg-subtle">{v.title}</div>
        <div className="mt-2 flex flex-wrap gap-1" role="group" aria-label={t("Why wasn't {title} helpful?", { title: v.title })}>
          {VIDEO_REASONS.map((r) => (
            <button key={r.value} type="button" aria-pressed={v.myReason === r.value} aria-disabled={busy || undefined} onClick={() => rate("down", v.myReason === r.value ? null : r.value)} className={chip(v.myReason === r.value)}>
              {t(r.label)}
            </button>
          ))}
        </div>
      </div>
    );
  }
  const button = (rating: VideoRating, label: string, icon?: ReactNode) => (
    <button
      ref={rating === "down" ? downRef : undefined}
      type="button"
      aria-pressed={v.myRating === rating}
      aria-disabled={busy || undefined}
      onClick={() => rate(v.myRating === rating ? null : rating)}
      className={chip(v.myRating === rating)}
    >
      {icon}
      {label}
    </button>
  );
  return (
    <div className="flex flex-col overflow-hidden rounded-xl border border-border bg-surface transition-colors hover:border-border-strong">
      <a href={`https://www.youtube.com/watch?v=${encodeURIComponent(v.videoId)}`} target="_blank" rel="noopener noreferrer" className="block">
        <div className="relative aspect-video bg-surface-2">
          {v.thumbnail && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={v.thumbnail} alt="" loading="lazy" className="size-full object-cover" />
          )}
          <PlayCircle className="absolute inset-0 m-auto size-10 text-white/90 drop-shadow" />
          {v.durationSeconds ? <span className="absolute right-1.5 bottom-1.5 rounded bg-black/75 px-1 text-[11px] text-white">{fmtDuration(v.durationSeconds)}</span> : null}
        </div>
        <div className="px-3 pt-3">
          <div className="line-clamp-2 text-[13px] text-fg">{v.title}</div>
          <div className="mt-0.5 text-[12px] text-fg-subtle">{v.channel}</div>
        </div>
      </a>
      {v.why && <p className="px-3 pt-1 text-[12px] text-fg-muted">{v.why}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-1 p-3 pt-2" role="group" aria-label={t("Rate {title}", { title: v.title })}>
        {button("up", t("Helpful"), <ThumbsUp aria-hidden />)}
        {button("ok", t("Okay"))}
        {button("down", t("Not helpful"), <ThumbsDown aria-hidden />)}
      </div>
    </div>
  );
}

const subhead = "mb-2 text-[12px] font-medium tracking-wide text-fg-subtle uppercase";

/** Under the title: what the lesson was written from, so a reader knows how far to trust it. */
function WrittenFrom({ l }: { l: LessonDetail }) {
  const t = useT();
  const src = l.sources;
  const n = src?.sources.length ?? 0;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-fg-subtle">
      {n > 0 ? (
        <a href="#lesson-sources" className="inline-flex items-center gap-1 rounded-md bg-surface-2 px-1.5 py-0.5 text-fg-muted hover:text-fg">
          <Globe className="size-3" aria-hidden /> {t.n(n, "Written from {n} web source", "Written from {n} web sources")}
          {src?.provider ? ` · ${WEB_PROVIDER_NAMES[src.provider]}` : ""}
        </a>
      ) : (
        <span className="inline-flex items-center gap-1 rounded-md bg-warning-soft px-1.5 py-0.5 text-warning">
          <CircleAlert className="size-3" aria-hidden /> {src?.note ? src.note : t("Written from the model's own knowledge: no web search is set up.")}
        </span>
      )}
      {l.model && <span>· {l.model}</span>}
      {l.seconds ? <span>· {t("{m} min", { m: Math.max(1, Math.round(l.seconds / 60)) })}</span> : null}
    </p>
  );
}

/** The pages the lesson was written from. Links come only from the search provider, never from the model. */
function LessonSourcesList({ l }: { l: LessonDetail }) {
  const t = useT();
  const src = l.sources;
  if (!src?.sources.length) return null;
  return (
    <section id="lesson-sources" className="border-t border-border pt-6 text-[13px]">
      <h3 className={subhead}>{t("Sources this lesson was written from")}</h3>
      <ol className="space-y-1">
        {src.sources.map((s) => {
          const href = webHref(s.url);
          return (
            <li key={s.n} className="flex gap-2">
              <span className="shrink-0 text-fg-subtle">[{s.n}]</span>
              {href ? (
                <a href={href} target="_blank" rel="noopener noreferrer" className="min-w-0 text-fg underline-offset-2 hover:underline">
                  {s.title} <span className="text-fg-subtle">· {domainOf(href)}</span>
                </a>
              ) : (
                <span className="min-w-0 text-fg">{s.title}</span>
              )}
            </li>
          );
        })}
      </ol>
      {src.queries.length > 0 && <p className="mt-2 text-[12px] text-fg-subtle">{t("Searched for: {q}", { q: src.queries.map((q) => `“${q}”`).join(", ") })}</p>}
      <p className="mt-1 text-[12px] text-fg-subtle">{t("The lesson is written in the model's own words, held to these pages and to the course's key facts. Open a source before you rely on a detail.")}</p>
    </section>
  );
}

/** Word and Markdown files, and a print view to save as PDF, of every written lesson. */
function ExportMenu({ id, written }: { id: string; written: number }) {
  const t = useT();
  if (!written) return null;
  return (
    <Menu>
      <MenuTrigger asChild>
        <TopBarButton aria-label={t("Export the course")}>
          <Download /> {t("Export")}
        </TopBarButton>
      </MenuTrigger>
      <MenuContent align="end">
        <MenuItem icon={<FileText />} onSelect={() => (window.location.href = `/api/courses/${id}/export?format=docx`)}>
          {t("Word document (.docx)")}
        </MenuItem>
        <MenuItem icon={<FileText />} onSelect={() => (window.location.href = `/api/courses/${id}/export?format=md`)}>
          {t("Markdown (.md)")}
        </MenuItem>
        <MenuItem icon={<Printer />} onSelect={() => window.open(`/courses/${id}/print`, "_blank", "noopener")}>
          {t("PDF (print view)")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
