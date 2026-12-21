"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Bookmark, BookOpenCheck, CircleAlert, GraduationCap, KeyRound, Library, Loader2, MoreHorizontal, RotateCcw, Search, Sparkles, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { TopBar } from "@/components/frame";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Input } from "@/components/ui/field";
import { formatTokens, timeAgo } from "@/components/ui/format";
import { Badge, EmptyState, Meter } from "@/components/ui/misc";
import { Dialog, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import { Skeleton } from "@/components/ui/spinner";
import type { CourseLevel } from "@/engine/schemas";
import { del, get, LEVEL_HINTS, LEVEL_NAMES, patch, post, useCourses, useSettings, type CourseSummary } from "@/lib/client";

const LEVELS: CourseLevel[] = ["basic", "intermediate", "advanced", "full"];
/** Lesson counts offered; "" leaves it to the course designer. */
const LESSON_COUNTS = ["", "5", "8", "10", "12", "15", "20", "25", "30"];
const TABS = [
  { v: "courses", l: "Your courses" },
  { v: "bookmarks", l: "Bookmarks" },
  { v: "archived", l: "Archived" },
] as const;
const EXAMPLES = [
  "Three-phase inverters: fundamentals, PWM, SVPWM, gate drivers, hardware and a worked example",
  "Buck converter design: inductor and capacitor selection, losses, loop compensation",
  "CAN bus: frames, arbitration, bit timing, error handling and a firmware example in C",
  "Convolutional neural networks from first principles, with PyTorch exercises",
];

export default function Home() {
  const [tab, setTab] = useState<(typeof TABS)[number]["v"]>("courses");
  const [q, setQ] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const courses = useCourses({ q: q.trim() || undefined, tag: tag ?? undefined, archived: tab === "archived" });
  const settings = useSettings();
  const list = courses.data?.courses ?? [];
  const tags = courses.data?.tags ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar icon={<Library />} title="Courses" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-5xl px-4 py-8 sm:px-8">
          <h1 className="font-serif text-[32px] leading-tight tracking-[-0.02em]">What do you want to learn?</h1>
          <p className="mt-1 max-w-2xl text-[13.5px] text-fg-subtle">
            Name a topic and a level. Learning AI researches the topic on the web, designs a course, and writes each lesson from the best sources it finds: theory, equations with their units and limits, a worked
            example, exercises with solutions, a quiz and real videos. Lessons are saved, so opening them again costs nothing.
          </p>

          {settings.data && !settings.data.ready && (
            <div className="mt-5 flex flex-wrap items-center gap-3 rounded-xl border border-accent-line bg-accent-soft px-4 py-3 text-[13px]">
              <KeyRound className="size-4 shrink-0 text-accent-text" />
              <span className="min-w-0 flex-1 text-fg">Add your model first: its address, API key and name. Web search and YouTube are optional but make lessons much better.</span>
              <Button asChild size="sm" variant="primary">
                <Link href="/settings">Open Settings</Link>
              </Button>
            </div>
          )}

          <Generate disabled={!settings.data?.ready} />

          <div className="mt-12 flex flex-wrap items-center gap-3">
            <div className="flex rounded-lg border border-border bg-surface p-0.5" role="tablist">
              {TABS.map((x) => (
                <button
                  key={x.v}
                  role="tab"
                  aria-selected={tab === x.v}
                  onClick={() => setTab(x.v)}
                  className={cn("h-7 rounded-md px-3 text-[13px] transition-colors", tab === x.v ? "bg-surface-3 text-fg" : "text-fg-muted hover:text-fg")}
                >
                  {x.l}
                </button>
              ))}
            </div>
            {tab !== "bookmarks" && (
              <label className="flex h-8 w-64 items-center gap-2 rounded-lg border border-border bg-surface px-2.5 focus-within:border-border-strong">
                <Search className="size-3.5 text-fg-subtle" />
                <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search courses and tags" aria-label="Search courses and tags" className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-fg-subtle" />
              </label>
            )}
          </div>
          {tab !== "bookmarks" && tags.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {tags.map((x) => (
                <button
                  key={x}
                  onClick={() => setTag(tag === x ? null : x)}
                  className={cn("h-6 rounded-full border px-2.5 text-[12px] transition-colors", tag === x ? "border-fg bg-fg text-bg" : "border-border text-fg-muted hover:border-border-strong hover:text-fg")}
                >
                  #{x}
                </button>
              ))}
            </div>
          )}

          <div className="mt-5">
            {tab === "bookmarks" ? (
              <Bookmarks />
            ) : courses.isLoading ? (
              <div className="grid gap-3 sm:grid-cols-2">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-40 rounded-xl" />
                ))}
              </div>
            ) : list.length === 0 ? (
              <EmptyState
                icon={<BookOpenCheck className="size-5" />}
                title={q || tag ? "No courses match" : tab === "archived" ? "Nothing archived" : "No courses yet"}
                description={q || tag || tab === "archived" ? undefined : "Your courses appear here, with how far you've got in each."}
              />
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {list.map((c) => (
                  <CourseCard key={c.id} c={c} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** The generate panel, on the page itself: a topic, a level, what to include, how many lessons. */
function Generate({ disabled }: { disabled: boolean }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [topic, setTopic] = useState("");
  const [level, setLevel] = useState<CourseLevel>("intermediate");
  const [brief, setBrief] = useState("");
  const [lessons, setLessons] = useState("");
  const [tags, setTags] = useState("");
  const [more, setMore] = useState(false);
  const create = useMutation({
    mutationFn: () =>
      post<{ id: string }>("/api/courses", {
        topic: topic.trim(),
        level,
        ...(brief.trim() ? { brief: brief.trim() } : {}),
        ...(lessons ? { lessonCount: Number(lessons) } : {}),
        tags: tags
          .split(",")
          .map((x) => x.trim().replace(/^#/, ""))
          .filter(Boolean),
      }),
    onSuccess: (c) => {
      qc.invalidateQueries({ queryKey: ["courses"] });
      router.push(`/courses/${c.id}`);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  return (
    <form
      className="mt-6 rounded-2xl border border-border bg-surface p-4 shadow-sm sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (topic.trim().length >= 3 && !disabled) create.mutate();
      }}
    >
      <label className="block">
        <span className="sr-only">Topic</span>
        <textarea
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (topic.trim().length >= 3 && !disabled) create.mutate();
            }
          }}
          rows={2}
          maxLength={300}
          placeholder="For example: field-oriented control of PMSM motors"
          className="w-full resize-none bg-transparent text-[16px] leading-relaxed text-fg outline-none placeholder:text-fg-subtle"
          data-testid="topic"
        />
      </label>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {EXAMPLES.map((x) => (
          <button key={x} type="button" onClick={() => setTopic(x)} className="rounded-full border border-border px-2.5 py-1 text-left text-[12px] text-fg-muted transition-colors hover:border-border-strong hover:text-fg">
            {x}
          </button>
        ))}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-1 rounded-lg border border-border bg-bg p-0.5 sm:grid-cols-4" role="radiogroup" aria-label="Level">
        {LEVELS.map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={level === l}
            title={LEVEL_HINTS[l]}
            onClick={() => setLevel(l)}
            className={cn("h-8 rounded-md text-[13px] transition-colors", level === l ? "bg-surface-3 text-fg" : "text-fg-muted hover:text-fg")}
          >
            {LEVEL_NAMES[l]}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[12px] text-fg-subtle">{LEVEL_HINTS[level]}</p>

      {more ? (
        <div className="mt-4 grid gap-4 sm:grid-cols-[1fr_200px]">
          <label className="block space-y-1.5 sm:row-span-2">
            <span className="block text-[12.5px] font-medium text-fg-muted">What should it include? (optional)</span>
            <textarea
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              rows={5}
              maxLength={3000}
              placeholder="For example: hardware and circuits, code examples in C, calculations, real applications, exercises and a final project."
              className="w-full rounded-lg border border-border bg-bg px-3 py-2 text-[13px] leading-relaxed text-fg outline-none placeholder:text-fg-subtle focus:border-border-strong"
            />
            <span className="block text-[12px] text-fg-subtle">Every lesson follows this.</span>
          </label>
          <label className="block space-y-1.5">
            <span className="block text-[12.5px] font-medium text-fg-muted">Number of lessons</span>
            <select value={lessons} onChange={(e) => setLessons(e.target.value)} className="h-9 w-full rounded-lg border border-border bg-bg px-3 text-[13px] text-fg">
              {LESSON_COUNTS.map((n) => (
                <option key={n} value={n}>
                  {n ? n : "Let the designer decide"}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1.5">
            <span className="block text-[12.5px] font-medium text-fg-muted">Tags (optional)</span>
            <Input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="power, motors" />
          </label>
        </div>
      ) : (
        <button type="button" onClick={() => setMore(true)} className="mt-3 text-[12.5px] text-fg-muted underline-offset-2 hover:text-fg hover:underline">
          What it should include, how many lessons, tags…
        </button>
      )}

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
        <span className="flex items-center gap-1.5 text-[12px] text-fg-subtle">
          <GraduationCap className="size-3.5" /> Key facts are researched first, so every lesson agrees with them.
        </span>
        <Button type="submit" variant="primary" disabled={disabled || topic.trim().length < 3} loading={create.isPending} data-testid="generate">
          <Sparkles className="size-3.5" /> Generate the course
        </Button>
      </div>
    </form>
  );
}

function CourseCard({ c }: { c: CourseSummary }) {
  const qc = useQueryClient();
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ["courses"] });
  const update = useMutation({ mutationFn: (body: { archived?: boolean }) => patch(`/api/courses/${c.id}`, body), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const remove = useMutation({
    mutationFn: () => del(`/api/courses/${c.id}`),
    onSuccess: () => {
      refresh();
      toast("Course deleted");
    },
  });
  const retry = useMutation({ mutationFn: () => post(`/api/courses/${c.id}/retry`), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const total = c.lessons.total;
  const progress = total ? c.lessons.completed / total : 0;
  const resume = c.lastLesson ?? 0;
  return (
    <div className="group relative flex flex-col rounded-xl border border-border bg-surface p-4 transition-colors hover:border-border-strong" data-testid="course-card">
      <div className="flex items-start gap-2">
        <Link href={`/courses/${c.id}`} className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-[14.5px] font-medium text-fg">{c.title}</h3>
          <p className="mt-0.5 line-clamp-1 text-[12.5px] text-fg-subtle">{c.topic}</p>
        </Link>
        <Menu>
          <MenuTrigger asChild>
            <button aria-label="Course options" className="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg">
              <MoreHorizontal className="size-4" />
            </button>
          </MenuTrigger>
          <MenuContent align="end">
            {c.archived ? (
              <MenuItem icon={<ArchiveRestore />} onSelect={() => update.mutate({ archived: false })}>
                Restore
              </MenuItem>
            ) : (
              <MenuItem icon={<Archive />} onSelect={() => update.mutate({ archived: true })}>
                Archive
              </MenuItem>
            )}
            <MenuSeparator />
            <MenuItem icon={<Trash2 />} danger onSelect={() => setConfirm(true)}>
              Delete
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <Badge>{LEVEL_NAMES[c.level]}</Badge>
        {c.tags.slice(0, 4).map((x) => (
          <Badge key={x}>#{x}</Badge>
        ))}
        {c.quiz && (
          <Badge tone={c.quiz.best / c.quiz.total >= 0.8 ? "success" : "neutral"}>
            Quiz {Math.round((100 * c.quiz.best) / c.quiz.total)}%
          </Badge>
        )}
      </div>
      <div className="mt-auto pt-4">
        {c.status === "generating" ? (
          <div className="flex items-center gap-2 text-[12.5px] text-fg-muted">
            <Loader2 className="size-3.5 animate-spin" /> Researching and designing the course…
          </div>
        ) : c.status === "failed" ? (
          <div className="flex items-center justify-between gap-2">
            <span className="flex min-w-0 items-center gap-1.5 text-[12.5px] text-danger">
              <CircleAlert className="size-3.5 shrink-0" /> <span className="truncate">{c.error ?? "The outline couldn't be written."}</span>
            </span>
            <Button size="sm" onClick={() => retry.mutate()} loading={retry.isPending}>
              <RotateCcw className="size-3.5" /> Try again
            </Button>
          </div>
        ) : (
          <>
            <div className="mb-2 flex items-center justify-between gap-2 text-[12px] text-fg-subtle">
              <span>
                {c.lessons.completed} of {total} lessons done · {c.lessons.written} written
                {c.lessons.writing > 0 && (
                  <span className="ml-1 inline-flex items-center gap-1 text-fg-muted">
                    · <Loader2 className="size-3 animate-spin" /> writing
                  </span>
                )}
              </span>
              <span>{timeAgo(c.lastOpenedAt ?? c.createdAt)}</span>
            </div>
            <Meter value={progress} />
            <div className="mt-3 flex items-center justify-between gap-2">
              <span className="text-[11.5px] text-fg-subtle">{c.tokens > 0 ? `${formatTokens(c.tokens)} tokens` : ""}</span>
              <Button size="sm" variant={c.lessons.completed ? "outline" : "primary"} onClick={() => router.push(`/courses/${c.id}?lesson=${resume}`)}>
                {c.lessons.completed || c.lastLesson !== null ? `Continue lesson ${resume + 1}` : "Start"}
              </Button>
            </div>
          </>
        )}
      </div>
      <Dialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete this course?"
        description="Its lessons, versions, progress, notes and bookmarks are deleted. This can't be undone."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              Delete
            </Button>
          </>
        }
      />
    </div>
  );
}

function Bookmarks() {
  const q = useQuery({ queryKey: ["bookmarks"], queryFn: () => get<{ courseId: string; courseTitle: string; ordinal: number; title: string; bookmarkedAt: string }[]>("/api/bookmarks") });
  if (q.isLoading) return <Skeleton className="h-24 rounded-xl" />;
  if (!q.data?.length) return <EmptyState icon={<Bookmark className="size-5" />} title="No bookmarks yet" description="Bookmark a lesson to find it here." />;
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface">
      {q.data.map((b) => (
        <Link key={`${b.courseId}-${b.ordinal}`} href={`/courses/${b.courseId}?lesson=${b.ordinal}`} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0 hover:bg-surface-2/40">
          <Bookmark className="size-4 shrink-0 text-fg-subtle" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13.5px] text-fg">{b.title}</div>
            <div className="truncate text-[12px] text-fg-subtle">{b.courseTitle}</div>
          </div>
          <span className="text-[12px] text-fg-subtle">{timeAgo(b.bookmarkedAt)}</span>
        </Link>
      ))}
    </div>
  );
}
