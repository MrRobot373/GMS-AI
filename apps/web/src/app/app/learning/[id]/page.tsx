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
  Flag,
  GraduationCap,
  PencilRuler,
  Send,
  UserCheck,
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
  ShieldAlert,
  ShieldCheck,
  Sigma,
  Sparkles,
  Target,
  ThumbsDown,
  ThumbsUp,
  X,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { markdownSections, splitForPicture, type VideoRating, type VideoReason } from "@aatmiq/shared";
import { Fragment, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { TopBar, TopBarButton } from "@/components/app/frame";
import { useCanUseModule, useProductName } from "@/components/app/session";
import { domainOf, webHref } from "@/components/chat/citations";
import { Equation, MathMarkdown } from "@/components/learning/math-markdown";
import { BESIDE_PICTURES, PictureGroupView } from "@/components/picture";
import { Button } from "@/components/ui/button";
import { Badge, EmptyState, Meter } from "@/components/ui/misc";
import { Skeleton } from "@/components/ui/spinner";
import { useT } from "@/i18n";
import { del, post, put } from "@/lib/api";
import { cn } from "@/lib/cn";
import {
  LEVEL_NAMES,
  PART_NAMES,
  PICTURE_NOTES,
  SEVERITY_NAMES,
  STAGE_TEXT,
  VIDEO_REASONS,
  WEB_PROVIDER_NAMES,
  useCourse,
  useLesson,
  type CourseDetail,
  type LessonDetail,
  type LessonImage,
  type LessonRow,
  type LessonVerification,
  type LessonVideo,
  type VideoCounts,
} from "@/lib/learning";
import { ModuleOff } from "@/components/app/module-off";

export default function CoursePageRoute() {
  return (
    <Suspense>
      <CoursePage />
    </Suspense>
  );
}

function CoursePage() {
  const t = useT();
  const allowed = useCanUseModule("learning");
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
  const ordinal = showLatest || showFacts ? null : fromUrl !== null ? Number(fromUrl) : (c?.lastLesson ?? (c?.lessons.length ? 0 : null));
  const select = (n: number | "latest" | "facts") => router.replace(`/app/learning/${id}?lesson=${n}`, { scroll: false });

  const generateAll = useMutation({
    mutationFn: () => post<{ queued: number }>(`/api/learning/courses/${id}/generate-all`),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["course", id] });
      toast(t.n(r.queued, "{n} lesson is being written", "{n} lessons are being written"));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const retry = useMutation({ mutationFn: () => post(`/api/learning/courses/${id}/retry`), onSuccess: () => qc.invalidateQueries({ queryKey: ["course", id] }), onError: (e: Error) => toast.error(e.message) });

  if (!allowed) return <ModuleOff />;
  if (course.isError) return <EmptyState title={t("Course not found")} action={<Button asChild><Link href="/app/learning">{t("Back to Learning")}</Link></Button>} />;

  const done = c?.lessons.filter((l) => l.completedAt).length ?? 0;
  const waiting = c?.lessons.filter((l) => l.status === "pending" || l.status === "failed").length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar
        icon={<BookOpenCheck />}
        leading={
          <Link href="/app/learning" aria-label={t("Back to Learning")} className="rounded-md p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg">
            <ArrowLeft className="size-4" />
          </Link>
        }
        title={c?.title ?? t("Course")}
        actions={
          c?.role === "owner" && c.status === "ready" && waiting > 0 ? (
            <TopBarButton onClick={() => generateAll.mutate()} disabled={generateAll.isPending}>
              <Sparkles /> {t("Write the remaining lessons")}
            </TopBarButton>
          ) : c?.status === "ready" ? (
            <ReviewActions c={c} waiting={waiting} />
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
                <ReviewStatus c={c} />
                <div className="flex flex-wrap gap-1.5">
                  <Badge>{t(LEVEL_NAMES[c.level])}</Badge>
                  {c.tags.map((x) => (
                    <Badge key={x}>#{x}</Badge>
                  ))}
                </div>
                {c.lessons.length > 0 && (
                  <div className="mt-4">
                    <div className="mb-1.5 text-[12px] text-fg-subtle">{t("{done} of {total} complete", { done, total: c.lessons.length })}</div>
                    <Meter value={done / c.lessons.length} />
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
                  {c.lessons.map((l) => (
                    <option key={l.ordinal} value={l.ordinal}>
                      {l.ordinal + 1}. {l.title}
                    </option>
                  ))}
                </select>
              </div>
              {showFacts && c.facts ? <FactsView c={c} /> : showLatest || ordinal === null ? <LatestView key={c.id} c={c} /> : <LessonReader courseId={id} ordinal={ordinal} total={c.lessons.length} onGo={select} />}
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
    mutationFn: () => post<{ status: string }>(`/api/learning/courses/${c.id}/latest`),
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
  const generate = useMutation({ mutationFn: () => post(`/api/learning/courses/${courseId}/lessons/${ordinal}/generate`), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const regenerate = useMutation({ mutationFn: () => post(`/api/learning/courses/${courseId}/lessons/${ordinal}/regenerate`), onSuccess: () => { refresh(); toast(t("A new version is being written. This one stays until it's ready.")); }, onError: (e: Error) => toast.error(e.message) });
  const check = useMutation({ mutationFn: () => post(`/api/learning/courses/${courseId}/lessons/${ordinal}/check`), onSuccess: () => { refresh(); toast(t("The lesson is being checked. This version stays until the checked one is ready.")); }, onError: (e: Error) => toast.error(e.message) });
  const restore = useMutation({ mutationFn: (v: number) => post(`/api/learning/courses/${courseId}/lessons/${ordinal}/restore`, { version: v }), onSuccess: () => { setVersion(null); refresh(); } });
  const state = useMutation({
    mutationFn: (body: { completed?: boolean; bookmarked?: boolean; note?: string | null; quiz?: { score: number; total: number } }) => put(`/api/learning/courses/${courseId}/lessons/${ordinal}/state`, body),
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
            {l.role === "owner" && (
              <Button variant="ghost" onClick={() => regenerate.mutate()} loading={regenerate.isPending} disabled={!!newer}>
                <RefreshCw className="size-3.5" /> {t("Write a new version")}
              </Button>
            )}
            {/* The check works on the current version, so it's offered only there. */}
            {l.canCheck && l.current && (
              <Button variant="ghost" onClick={() => check.mutate()} loading={check.isPending} disabled={!!newer || l.stage === "checking"}>
                <ShieldCheck className="size-3.5" /> {t("Check this lesson")}
              </Button>
            )}
          </div>
          <ReportBox key={`${l.id}-report`} l={l} courseId={courseId} onDone={refresh} />
          <NoteBox key={`${l.id}-note`} initial={l.state?.note ?? ""} onSave={(note) => state.mutate({ note: note || null })} />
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

/** A lesson part with its pictures under the headings they explain: after the first paragraph, or beside it. */
function Illustrated({ part, content, images, onRemove }: { part: LessonImage["part"]; content: string; images: LessonImage[]; onRemove?: (id: string) => void }) {
  const blocks = useMemo(() => {
    const left = images.filter((i) => i.part === part);
    if (!left.length) return [{ text: content, pictures: left }];
    const out: { text: string; pictures: LessonImage[] }[] = [];
    for (const s of markdownSections(content)) {
      const here = left.filter((i) => i.heading === s.heading);
      if (!here.length) {
        out.push({ text: s.text, pictures: [] });
        continue;
      }
      // A heading used twice has its picture under the first.
      for (const i of here) left.splice(left.indexOf(i), 1);
      // Beside the text: straight after the heading, so the words run next to it.
      const at = here[0]!.layout === "side" ? (s.heading === null ? 0 : s.text.indexOf("\n") + 1 || s.text.length) : null;
      const [before, after] = at === null ? splitForPicture(s.text) : [s.text.slice(0, at), s.text.slice(at)];
      out.push({ text: before, pictures: here });
      if (after.trim()) out.push({ text: after, pictures: [] });
    }
    // The heading was reworded by a check: the picture still belongs to this part.
    for (const g of new Set(left.map((i) => i.group ?? i.id))) out.push({ text: "", pictures: left.filter((i) => (i.group ?? i.id) === g) });
    return out;
  }, [part, content, images]);
  return (
    <div className={BESIDE_PICTURES}>
      {blocks.map((b, i) => (
        <Fragment key={i}>
          {b.text.trim() && <MathMarkdown content={b.text} />}
          {b.pictures.length > 0 && <PictureGroupView group={{ layout: b.pictures[0]!.layout ?? "one", items: b.pictures }} onRemove={onRemove} />}
        </Fragment>
      ))}
    </div>
  );
}

/** While pictures are looked for, and why there are none, with Find pictures for the course's owner. */
function PictureNote({ l, finding, onFind }: { l: LessonDetail; finding: boolean; onFind: () => void }) {
  const t = useT();
  if (l.images?.status === "finding")
    return (
      <p className="mt-4 flex items-center gap-1.5 text-[12.5px] text-fg-subtle" role="status">
        <Loader2 className="size-3.5 animate-spin" aria-hidden /> {t("Finding pictures for this lesson. You can read on: they appear as they're found.")}
      </p>
    );
  if (l.images?.items.length || !l.canPicture || !l.current) return null;
  const why = l.images?.note ? t(PICTURE_NOTES[l.images.note]) : null;
  return (
    <div className="mt-4 flex flex-wrap items-center gap-2 text-[12.5px] text-fg-subtle">
      {why && <span>{why}</span>}
      <Button size="sm" variant="outline" onClick={onFind} loading={finding}>
        <ImageIcon className="size-3.5" /> {t("Find pictures")}
      </Button>
    </div>
  );
}

function LessonBody({ l, courseId, onQuizDone }: { l: LessonDetail; courseId: string; onQuizDone: (score: number, total: number) => void }) {
  const t = useT();
  const productName = useProductName();
  const c = l.content!;
  const [checkOpen, setCheckOpen] = useState(false);
  const qc = useQueryClient();
  const reload = () => qc.invalidateQueries({ queryKey: ["lesson", courseId, l.ordinal] });
  const failed = (e: Error) => toast.error(e.message);
  const find = useMutation({ mutationFn: () => post(`/api/learning/courses/${courseId}/lessons/${l.ordinal}/images`), onSuccess: reload, onError: failed });
  const remove = useMutation({ mutationFn: (id: string) => del(`/api/learning/courses/${courseId}/lessons/${l.ordinal}/images/${id}`), onSuccess: reload, onError: failed });
  const shown = l.images?.items ?? [];
  const removePicture = l.role === "owner" ? (id: string) => remove.mutate(id) : undefined;
  return (
    <div className="mt-3 space-y-8">
      {/* 1. Title and objectives */}
      <header>
        <h1 className="font-serif text-[30px] leading-tight tracking-[-0.02em] text-fg">{c.title}</h1>
        {l.verification && <CheckBadges v={l.verification} checking={l.stage === "checking"} onOpen={() => setCheckOpen(true)} />}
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
        <Illustrated part="theory" content={c.theory} images={shown} onRemove={removePicture} />
      </Part>

      {/* 3. Explanation */}
      <Part n={3} icon={<Lightbulb />} title={t("Explanation")}>
        <Illustrated part="explanation" content={c.explanation} images={shown} onRemove={removePicture} />
        <PictureNote l={l} finding={find.isPending} onFind={() => find.mutate()} />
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
              ? t("Video suggestions are off: your admin can turn them on in Admin → Settings.")
              : l.videosNote === "blocked"
                ? t("YouTube asked this server to sign in, so no videos were added. Your admin can give yt-dlp a cookies file or a proxy.")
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
          <Quiz key={`${l.id}-quiz-${l.verification?.checkedAt ?? ""}`} questions={c.quiz!} best={l.state?.quizBest ?? null} bestOf={l.state?.quizTotal ?? null} onDone={onQuizDone} />
        </Part>
      )}

      {l.verification && <CheckDetails v={l.verification} checking={l.stage === "checking"} open={checkOpen} onToggle={setCheckOpen} />}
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

/** "Report an error": what the learner says is wrong; the owner's next check verifies it. Reports so far below. */
function ReportBox({ l, courseId, onDone }: { l: LessonDetail; courseId: string; onDone: () => void }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: () => post(`/api/learning/courses/${courseId}/lessons/${l.ordinal}/reports`, { text }),
    onSuccess: () => {
      setText("");
      setOpen(false);
      onDone();
      toast(l.role === "owner" ? t("Reported. Check this lesson to have it verified.") : t("Thanks. The course's author will have it checked."));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const openReports = l.reports.filter((r) => !r.resolvedAt);
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <Flag className="size-3.5" /> {t("Report an error")}
        </Button>
        {openReports.length > 0 && (
          <span className="text-[12px] text-warning">{t.n(openReports.length, "{n} report waiting for a check", "{n} reports waiting for a check")}</span>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-2">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={3}
            maxLength={2000}
            placeholder={t("What's wrong, and what's right instead (a source helps)")}
            aria-label={t("What's wrong")}
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-[13px] outline-none placeholder:text-fg-subtle focus:border-border-strong"
          />
          <Button size="sm" onClick={() => send.mutate()} loading={send.isPending} disabled={text.trim().length < 5}>
            <Send className="size-3.5" /> {t("Send report")}
          </Button>
        </div>
      )}
      {l.reports.length > 0 && (
        <ul className="mt-2 space-y-1.5 text-[12.5px]">
          {l.reports.map((r) => (
            <li key={r.id} className="flex gap-2">
              {r.resolvedAt ? <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" aria-label={t("Checked")} /> : <Flag className="mt-0.5 size-3.5 shrink-0 text-warning" aria-label={t("Waiting for a check")} />}
              <span className="text-fg-muted">
                {r.text}
                <span className="text-fg-subtle"> · {r.mine ? t("you") : (r.by ?? t("someone"))}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Where the course is in expert review, at the top of its outline. */
function ReviewStatus({ c }: { c: CourseDetail }) {
  const t = useT();
  const r = c.review;
  if (c.role === "learner")
    return (
      <div className="mb-3 flex items-center gap-1.5 text-[12px] text-success">
        <UserCheck className="size-3.5" /> {t("Expert-reviewed · by {author}", { author: c.author ?? t("a colleague") })}
      </div>
    );
  if (!r) return null;
  return (
    <div className={cn("mb-3 rounded-lg px-3 py-2 text-[12px]", r.status === "approved" ? "bg-success-soft text-success" : r.status === "changes" ? "bg-warning-soft text-warning" : "bg-surface-2 text-fg-muted")}>
      {r.status === "approved"
        ? t("Approved by {name}: shared with your workspace", { name: r.reviewerName ?? t("a reviewer") })
        : r.status === "changes"
          ? t("{name} asked for changes", { name: r.reviewerName ?? t("The reviewer") })
          : c.role === "reviewer"
            ? t("{author} asked you to review this course", { author: c.author ?? t("A colleague") })
            : t("Waiting for review")}
      {r.note && <p className="mt-1 text-fg-muted">“{r.note}”</p>}
    </div>
  );
}

/** Submit for review (the owner), or approve / send back (a reviewer). */
function ReviewActions({ c, waiting }: { c: CourseDetail; waiting: number }) {
  const t = useT();
  const qc = useQueryClient();
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const done = () => {
    qc.invalidateQueries({ queryKey: ["course", c.id] });
    qc.invalidateQueries({ queryKey: ["courses"] });
    qc.invalidateQueries({ queryKey: ["team-courses"] });
  };
  const submit = useMutation({ mutationFn: () => post(`/api/learning/courses/${c.id}/submit`), onSuccess: () => { done(); toast(t("Submitted. A workspace admin will review it.")); }, onError: (e: Error) => toast.error(e.message) });
  const unshare = useMutation({ mutationFn: () => post(`/api/learning/courses/${c.id}/unshare`), onSuccess: done, onError: (e: Error) => toast.error(e.message) });
  const review = useMutation({
    mutationFn: (decision: "approve" | "changes") => post(`/api/learning/courses/${c.id}/review`, decision === "approve" ? { decision } : { decision, note }),
    onSuccess: (_, decision) => {
      done();
      setAsking(false);
      toast(decision === "approve" ? t("Approved: everyone in the workspace can take this course now.") : t("Sent back to the author with your note."));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  if (c.role === "reviewer")
    return asking ? (
      <div className="flex items-center gap-2">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={t("What should change?")}
          aria-label={t("What should change?")}
          className="h-8 w-64 rounded-lg border border-border bg-surface px-2 text-[13px] outline-none focus:border-border-strong"
        />
        <TopBarButton onClick={() => review.mutate("changes")} disabled={review.isPending || note.trim().length < 5}>
          <Send /> {t("Send back")}
        </TopBarButton>
      </div>
    ) : (
      <div className="flex items-center gap-2">
        <TopBarButton onClick={() => setAsking(true)}>{t("Ask for changes")}</TopBarButton>
        <TopBarButton onClick={() => review.mutate("approve")} disabled={review.isPending}>
          <UserCheck /> {t("Approve and share")}
        </TopBarButton>
      </div>
    );
  if (c.role !== "owner") return null;
  if (c.review?.status === "submitted" || c.sharedAt)
    return (
      <TopBarButton onClick={() => unshare.mutate()} disabled={unshare.isPending}>
        {c.sharedAt ? t("Stop sharing") : t("Withdraw from review")}
      </TopBarButton>
    );
  return (
    <TopBarButton onClick={() => submit.mutate()} disabled={submit.isPending || waiting > 0} title={waiting > 0 ? t("Write every lesson first") : undefined}>
      <Send /> {t("Submit for review")}
    </TopBarButton>
  );
}

type Rated = { myRating: VideoRating | null; myReason: VideoReason | null; counts: VideoCounts };

/** The lesson's videos (up to seven), each rated Helpful, Okay or Not helpful: ratings steer later picks for everyone. */
function LessonVideos({ courseId, ordinal, videos }: { courseId: string; ordinal: number; videos: LessonVideo[] }) {
  const t = useT();
  const qc = useQueryClient();
  const rate = useMutation({
    mutationFn: (b: { videoId: string; rating: VideoRating | null; reason?: VideoReason | null }) =>
      put<Rated>(`/api/learning/courses/${courseId}/lessons/${ordinal}/videos/${encodeURIComponent(b.videoId)}/feedback`, { rating: b.rating, reason: b.reason ?? null }),
    // One rating per person and video: every cached version of this lesson shows it.
    onSuccess: (r, b) =>
      qc.setQueriesData<LessonDetail>({ queryKey: ["lesson", courseId, ordinal] }, (old) =>
        old?.videos ? { ...old, videos: old.videos.map((v) => (v.videoId === b.videoId ? { ...v, ...r } : v)) } : old,
      ),
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        {videos.map((v) => (
          <VideoCard key={v.videoId} v={v} busy={rate.isPending && rate.variables?.videoId === v.videoId} onRate={(rating, reason) => rate.mutate({ videoId: v.videoId, rating, reason })} />
        ))}
      </div>
      <p className="mt-2 text-[12px] text-fg-subtle">{t("Your ratings help pick better videos for everyone in your organization.")}</p>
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
  const button = (rating: VideoRating, label: string, count: number, icon?: ReactNode) => (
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
      {count > 0 && <span className="text-fg-subtle tabular-nums">{count}</span>}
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
        {button("up", t("Helpful"), v.counts.up, <ThumbsUp aria-hidden />)}
        {button("ok", t("Okay"), v.counts.ok)}
        {button("down", t("Not helpful"), v.counts.down, <ThumbsDown aria-hidden />)}
      </div>
    </div>
  );
}

/** "Checked", "Checked · 3 corrections" or "Not checked" by the title; they open the details below. */
function CheckBadges({ v, checking, onOpen }: { v: LessonVerification; checking: boolean; onOpen: () => void }) {
  const t = useT();
  const fixed = v.issues.filter((i) => !i.open).length;
  const open = v.issues.length - fixed;
  const link = "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-border-strong";
  // The sites the lesson was written (or checked) from, so where its facts come from shows first.
  const sites = [...new Set(v.sources.map((s) => domainOf(s.url)).filter(Boolean))];
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {v.sources.length > 0 && (
        <a href="#lesson-check" onClick={onOpen} className={link} title={sites.join(", ")}>
          <Badge>
            <Globe className="size-3" /> {t.n(v.sources.length, "Based on {n} web source", "Based on {n} web sources")}
            {sites.length > 0 && <span className="text-fg-subtle">· {sites.slice(0, 2).join(", ")}{sites.length > 2 ? ` +${sites.length - 2}` : ""}</span>}
          </Badge>
        </a>
      )}
      <a href="#lesson-check" onClick={onOpen} className={link}>
        {checking ? (
          <Badge>
            <Loader2 className="size-3 animate-spin" /> {t("Checking…")}
          </Badge>
        ) : v.status === "not_checked" ? (
          <Badge tone="warning">
            <ShieldAlert className="size-3" /> {t("Not checked")}
          </Badge>
        ) : (
          <Badge tone="success">
            <ShieldCheck className="size-3" /> {fixed ? t.n(fixed, "Checked · {n} correction", "Checked · {n} corrections") : t("Checked")}
          </Badge>
        )}
      </a>
      {open > 0 && (
        <a href="#lesson-check" onClick={onOpen} className={link}>
          <Badge tone="danger">{t.n(open, "{n} value to verify", "{n} values to verify")}</Badge>
        </a>
      )}
    </div>
  );
}

const fmtNum = (v: number) => String(Number(v.toPrecision(6)));
const subhead = "mb-2 text-[12px] font-medium tracking-wide text-fg-subtle uppercase";

/** How this lesson was checked: model and date, corrections, arithmetic and the web sources. */
function CheckDetails({ v, checking, open, onToggle }: { v: LessonVerification; checking: boolean; open: boolean; onToggle: (open: boolean) => void }) {
  const t = useT();
  // What the sources were for: writing and checking it, checking it later ("Check this lesson"), or only writing it (the check didn't run).
  const sourcesLine = (n: number, provider: string) =>
    v.status === "not_checked"
      ? v.rechecked
        ? t.n(n, "{n} web source was found through {provider}, but the check didn't run.", "{n} web sources were found through {provider}, but the check didn't run.", { provider })
        : t.n(n, "Written with {n} web source found through {provider}.", "Written with {n} web sources found through {provider}.", { provider })
      : v.rechecked
        ? t.n(n, "Checked against {n} web source found through {provider}.", "Checked against {n} web sources found through {provider}.", { provider })
        : t.n(n, "Written and checked with {n} web source found through {provider}.", "Written and checked with {n} web sources found through {provider}.", { provider });
  const sourceHref = (n: number) => webHref(v.sources.find((s) => s.n === n)?.url);
  return (
    <section id="lesson-check" className="scroll-mt-6 border-t border-border pt-6">
      <details open={open} onToggle={(e) => onToggle(e.currentTarget.open)}>
        <summary className="flex cursor-pointer items-center gap-2 text-[15px] font-medium text-fg">
          <span className="flex size-6 items-center justify-center rounded-md bg-surface-2 text-fg-muted [&>svg]:size-3.5">{v.status === "not_checked" ? <ShieldAlert /> : <ShieldCheck />}</span>
          {t("How this lesson was checked")}
        </summary>
        <div className="mt-4 space-y-5 text-[13px]">
          <div className="space-y-1 text-fg-muted">
            {v.status === "not_checked" ? (
              <p>
                {!checking && t("This lesson wasn't checked.")} {v.reason}
              </p>
            ) : (
              <p>{t("Checked by {model} on {date}.", { model: v.model ?? t("the Advanced model"), date: t.date(v.checkedAt, { day: "numeric", month: "long", year: "numeric" }) })}</p>
            )}
            {v.sources.length > 0 && v.provider ? (
              <p>{sourcesLine(v.sources.length, t(WEB_PROVIDER_NAMES[v.provider]))}</p>
            ) : v.researchNote ? (
              <p className="text-warning">{v.researchNote}</p>
            ) : !v.provider ? (
              <p>{t("Web search isn't set up, so no web sources were used.")}</p>
            ) : null}
          </div>

          {v.issues.length > 0 ? (
            <div>
              <h3 className={subhead}>{t("Corrections")}</h3>
              <ul className="space-y-2">
                {v.issues.map((i, k) => (
                  <li key={k} className="rounded-lg border border-border bg-surface p-3">
                    <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
                      <Badge>{t(PART_NAMES[i.part])}</Badge>
                      <Badge tone={i.severity === "high" ? "danger" : i.severity === "medium" ? "warning" : "neutral"}>{t(SEVERITY_NAMES[i.severity])}</Badge>
                      {i.open && <Badge tone="danger">{t("Not corrected")}</Badge>}
                      {i.sources.map((n) => {
                        const href = sourceHref(n);
                        return href ? (
                          <a key={n} href={href} target="_blank" rel="noopener noreferrer" title={domainOf(href)} className="text-[12px] text-fg-muted underline-offset-2 hover:text-fg hover:underline">
                            [{n}]
                          </a>
                        ) : null;
                      })}
                    </div>
                    <p className="text-fg">{i.problem}</p>
                    <p className="mt-1 flex gap-1.5 text-fg-muted">
                      <ArrowRight className="mt-0.5 size-3.5 shrink-0" aria-hidden /> <span>{i.fix}</span>
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          ) : v.status !== "not_checked" ? (
            <p className="text-fg-muted">{t("Nothing needed correcting.")}</p>
          ) : null}

          {v.proof && (v.proof.code.length > 0 || v.proof.quiz || v.proof.problems > 0) && (
            <div>
              <h3 className={subhead}>{t("Tried out")}</h3>
              <ul className="space-y-1 text-fg-muted">
                {v.proof.quiz && <li>{t("Quiz answered without seeing the key: {agreed} of {asked} agreed.", v.proof.quiz)}</li>}
                {v.proof.problems > 0 && <li>{t.n(v.proof.problems, "{n} problem worked again from its statement.", "{n} problems worked again from their statements.")}</li>}
                {v.proof.code.map((x, k) => (
                  <li key={k} className="flex items-start gap-1.5">
                    {x.ok === true ? <Check className="mt-0.5 size-3.5 shrink-0 text-success" aria-hidden /> : x.ok === false ? <X className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden />}
                    <span>
                      {x.label}: {x.ok === true ? t("run, and it came out as the lesson says") : x.ok === false ? t("run, and it didn't come out as the lesson says") : t("couldn't be run here")}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {v.calc.length > 0 && (
            <div>
              <h3 className={subhead}>{t("Arithmetic checks")}</h3>
              <div className="overflow-x-auto">
                <table className="w-full text-[12.5px]">
                  <thead>
                    <tr className="text-left text-fg-subtle">
                      <th className="py-1 pr-3 font-normal">{t("Calculation")}</th>
                      <th className="py-1 pr-3 font-normal">{t("Expression")}</th>
                      <th className="py-1 pr-3 font-normal">{t("Lesson says")}</th>
                      <th className="py-1 pr-3 font-normal">{t("Worked out")}</th>
                      <th className="py-1 font-normal">
                        <span className="sr-only">{t("Result")}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.calc.map((x, k) => (
                      <tr key={k} className="border-t border-border">
                        <td className="py-1 pr-3 text-fg-muted">{x.label}</td>
                        <td className="py-1 pr-3 font-mono text-fg">{x.expression}</td>
                        <td className="py-1 pr-3 font-mono text-fg-muted">{fmtNum(x.claimed)}</td>
                        <td className="py-1 pr-3 font-mono text-fg-muted">{x.computed === null ? "—" : fmtNum(x.computed)}</td>
                        <td className="py-1">
                          {x.ok === true ? (
                            <>
                              <Check className="size-3.5 text-success" aria-hidden /> <span className="sr-only">{t("Matches")}</span>
                            </>
                          ) : x.ok === false ? (
                            <>
                              <X className="size-3.5 text-danger" aria-hidden /> <span className="sr-only">{t("Doesn't match")}</span>
                            </>
                          ) : (
                            <span className="text-fg-subtle">{t("Couldn't be worked out")}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-1.5 text-[12px] text-fg-subtle">{t("Worked out by the calculators' engine, not by a model.")}</p>
            </div>
          )}

          {v.sources.length > 0 && (
            <div>
              <h3 className={subhead}>{t("Sources")}</h3>
              <ol className="space-y-1">
                {v.sources.map((s) => {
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
            </div>
          )}
        </div>
      </details>
    </section>
  );
}
