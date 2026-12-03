"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookMarked,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  FileText,
  FileUp,
  History,
  Library,
  Loader2,
  Quote,
  RefreshCw,
  Search,
  SearchX,
  Send,
  ShieldCheck,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import { TopBar } from "@/components/app/frame";
import { ModuleOff } from "@/components/app/module-off";
import { useCanUseModule, useSession } from "@/components/app/session";
import { ACCEPT } from "@/components/documents/use-documents";
import { ProjectIcon, useProjects } from "@/components/projects/projects";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Badge, EmptyState, Switch, Tooltip } from "@/components/ui/misc";
import { Dialog, Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/overlay";
import { Skeleton } from "@/components/ui/spinner";
import { msg, useT } from "@/i18n";
import { ApiError, formatBytes, get, post, put, readSse } from "@/lib/api";
import { cn } from "@/lib/cn";
import { timeAgo } from "@/lib/format";

interface KCitation {
  n: number;
  chunkId: string;
  documentId: string;
  name: string;
  version: number;
  page: number | null;
  excerpt: string;
  scope: "project" | "general";
  label?: string | null;
  cited?: boolean;
  /** No longer open to this person (removed from the project, or access lost): nothing of it is shown. */
  unavailable?: boolean;
}

interface Answer {
  /** This page's own key for it (a question being answered has no queryId yet). */
  key: number;
  queryId: string | null;
  question: string;
  text: string;
  status: "streaming" | "answered" | "not_found" | "error";
  citations: KCitation[];
  error?: string;
  general?: boolean;
}

interface SourceRow {
  id: string;
  name: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  sizeBytes: number;
  pageCount: number | null;
  chunkCount: number | null;
  version: number;
  contentHash: string | null;
  supersededById: string | null;
  embedded: boolean;
  duplicateOf: string | null;
  addedAt: string;
}

interface KnowledgeProject {
  project: { id: string; name: string; color: string; workspaceId: string };
  canEdit: boolean;
  sources: SourceRow[];
  stats: { documents: number; ready: number; processing: number; failed: number; pages: number; chunks: number; superseded: number };
}

const LAST = "gem.knowledge.project";
const TABS = [
  { v: "ask", l: msg("Ask") },
  { v: "sources", l: msg("Sources") },
  { v: "references", l: msg("General references") },
] as const;
type Tab = (typeof TABS)[number]["v"];

let nextKey = 1;

const useKnowledgeProject = (projectId: string) =>
  useQuery({
    queryKey: ["knowledge-project", projectId],
    queryFn: () => get<KnowledgeProject>(`/api/knowledge/projects/${projectId}`),
    enabled: !!projectId,
    refetchInterval: (q) => (q.state.data?.stats.processing ? 2000 : false),
    retry: false,
  });

export default function KnowledgeRoute() {
  return (
    <Suspense>
      <KnowledgePage />
    </Suspense>
  );
}

function KnowledgePage() {
  const t = useT();
  const allowed = useCanUseModule("knowledge");
  const { workspaceId } = useSession();
  const projects = useProjects(allowed ? workspaceId : "");
  const search = useSearchParams();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("ask");
  const [answers, setAnswers] = useState<Answer[]>([]);

  // Only projects whose documents this person may read: an admin also sees the others in the list of projects.
  const all = projects.data ?? [];
  const list = all.filter((p) => p.member !== false);
  // The project: from the link, else the last one used here, else the first.
  const fromUrl = search.get("project");
  let saved: string | null = null;
  try {
    saved = typeof window !== "undefined" ? localStorage.getItem(LAST) : null;
  } catch {
    saved = null;
  }
  const projectId = (fromUrl && list.some((p) => p.id === fromUrl) ? fromUrl : null) ?? (saved && list.some((p) => p.id === saved) ? saved : null) ?? list[0]?.id ?? null;
  const current = list.find((p) => p.id === projectId);
  useEffect(() => {
    if (!projectId) return;
    try {
      localStorage.setItem(LAST, projectId);
    } catch {
      /* not kept */
    }
  }, [projectId]);
  useEffect(() => setAnswers([]), [projectId]);
  const choose = (id: string) => router.replace(`/app/knowledge?project=${id}`, { scroll: false });
  const k = useKnowledgeProject(projectId ?? "");
  const docs = k.data?.stats.documents;

  if (!allowed) return <ModuleOff />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar icon={<Library />} title={t("Knowledge")} />
      <div className="min-h-0 flex-1 overflow-y-auto" id="knowledge-scroll">
        <div className="mx-auto max-w-6xl px-4 py-8 sm:px-8">
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div className="min-w-0">
              <h1 className="font-serif text-[30px] leading-tight tracking-[-0.02em]">{t("Knowledge")}</h1>
              <p className="mt-1 max-w-xl text-[13px] text-fg-subtle">{t("Ask a project's documents and get answers that cite the document, version and page.")}</p>
            </div>
            {list.length > 0 && current && (
              <Menu>
                <MenuTrigger asChild>
                  <button className="flex h-9 max-w-[320px] items-center gap-2 rounded-lg border border-border bg-surface px-3 text-[13px] text-fg transition-colors hover:border-border-strong" data-testid="knowledge-project">
                    <ProjectIcon color={current.color} />
                    <span className="truncate">{current.name}</span>
                    <ChevronDown className="size-3.5 shrink-0 text-fg-subtle" />
                  </button>
                </MenuTrigger>
                <MenuContent align="end" className="max-h-80 w-72 overflow-y-auto">
                  <MenuLabel>{t("Project")}</MenuLabel>
                  {list.map((p) => (
                    <MenuItem key={p.id} onSelect={() => choose(p.id)} icon={<ProjectIcon color={p.color} />} shortcut={p.id === projectId ? <Check className="size-3.5" /> : t.n(p.sourceCount, "{n} doc", "{n} docs")}>
                      {p.name}
                    </MenuItem>
                  ))}
                </MenuContent>
              </Menu>
            )}
          </div>

          {projects.isLoading ? (
            <Skeleton className="mt-8 h-40" />
          ) : (
            <>
              <div className="mt-6 flex gap-5 border-b border-border" role="tablist">
                {TABS.map((x) => (
                  <button
                    key={x.v}
                    role="tab"
                    aria-selected={tab === x.v}
                    onClick={() => setTab(x.v)}
                    className={cn("-mb-px flex items-center gap-1.5 border-b-2 pb-2.5 text-[13.5px] transition-colors", tab === x.v ? "border-fg text-fg" : "border-transparent text-fg-muted hover:text-fg")}
                  >
                    {t(x.l)}
                    {x.v === "sources" && docs !== undefined && <span className="rounded-full bg-surface-2 px-1.5 text-[11px] text-fg-subtle tabular-nums">{docs}</span>}
                  </button>
                ))}
              </div>
              <div className="mt-6">
                {!projectId && tab !== "references" && (
                  <EmptyState
                    art="empty-projects"
                    icon={<Library className="size-5" />}
                    title={all.length ? t("You aren't in any project yet") : t("No projects yet")}
                    description={all.length ? t("Knowledge answers from the documents of projects you're in. Admins see every project but read only those they own or were added to.") : t("Knowledge answers from a project's sources. Create a project and add its documents first.")}
                    action={
                      <Button asChild>
                        <Link href="/app/projects">{t("Go to Projects")}</Link>
                      </Button>
                    }
                  />
                )}
                {projectId && tab === "ask" &&<Ask projectId={projectId} answers={answers} setAnswers={setAnswers} toSources={() => setTab("sources")} />}
                {projectId && tab === "sources" && <Sources projectId={projectId} />}
                {tab === "references" && <References />}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** "[2]" in the answer becomes a chip that opens the passage. */
function AnswerText({ text, citations, onCite }: { text: string; citations: KCitation[]; onCite: (n: number) => void }) {
  const ns = new Set(citations.map((c) => c.n));
  const linked = text.replace(/\[(\d{1,3})\](?!\()/g, (m, n) => (ns.has(Number(n)) ? `[${n}](#kcite-${n})` : m));
  return (
    <div className="prose-chat">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          a: ({ children, href }) => {
            const n = href?.startsWith("#kcite-") ? Number(href.slice(7)) : null;
            const c = n ? citations.find((x) => x.n === n) : undefined;
            if (c)
              return (
                <Tooltip content={`${c.name} · v${c.version}${c.page ? ` · p. ${c.page}` : ""}`}>
                  <button type="button" onClick={() => onCite(c.n)} className="mx-0.5 inline-flex h-[18px] min-w-[18px] -translate-y-px items-center justify-center rounded-[5px] border border-accent/40 bg-accent-soft px-1 align-middle text-[10.5px] font-medium text-accent no-underline hover:border-accent">
                    {c.n}
                  </button>
                </Tooltip>
              );
            return (
              <a href={href} target="_blank" rel="noreferrer noopener">
                {children}
              </a>
            );
          },
        }}
      >
        {linked}
      </ReactMarkdown>
    </div>
  );
}

type SetAnswers = (f: (a: Answer[]) => Answer[]) => void;

function Ask({ projectId, answers, setAnswers, toSources }: { projectId: string; answers: Answer[]; setAnswers: SetAnswers; toSources: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const k = useKnowledgeProject(projectId);
  const [question, setQuestion] = useState("");
  const [general, setGeneral] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<{ queryId: string; n: number } | null>(null);
  const abort = useRef<AbortController | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  const patch = (key: number, f: (a: Answer) => Answer) => setAnswers((list) => list.map((a) => (a.key === key ? f(a) : a)));
  const ask = async (text?: string) => {
    const q = (text ?? question).trim();
    if (q.length < 3 || busy) return;
    setBusy(true);
    setQuestion("");
    const key = nextKey++;
    setAnswers((list) => [{ key, queryId: null, question: q, text: "", status: "streaming", citations: [], general }, ...list]);
    abort.current = new AbortController();
    try {
      const res = await fetch("/api/knowledge/ask", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify({ projectId, question: q, includeGeneral: general }), signal: abort.current.signal });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new ApiError(res.status, d.error ?? t("The question couldn't be answered."), d.code);
      }
      for await (const ev of readSse(res)) {
        if (ev.event === "start") patch(key, (a) => ({ ...a, queryId: ev.data.queryId, citations: ev.data.citations }));
        else if (ev.event === "delta") patch(key, (a) => ({ ...a, text: a.text + ev.data.text }));
        else if (ev.event === "done") patch(key, (a) => ({ ...a, text: ev.data.answer, status: ev.data.status, citations: ev.data.citations }));
        else if (ev.event === "error") patch(key, (a) => ({ ...a, status: "error", error: ev.data.message }));
      }
      qc.invalidateQueries({ queryKey: ["knowledge-queries", projectId] });
    } catch (e) {
      if ((e as Error).name !== "AbortError") patch(key, (a) => ({ ...a, status: "error", error: (e as Error).message }));
    } finally {
      setBusy(false);
    }
  };
  const openPast = (a: Omit<Answer, "key">) => {
    setAnswers((list) => [{ ...a, key: nextKey++ }, ...list.filter((x) => x.queryId !== a.queryId)]);
    document.getElementById("knowledge-scroll")?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const stats = k.data?.stats;
  const empty = stats && stats.ready === 0;

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_280px]">
      <div className="min-w-0 space-y-5">
        <div className="rounded-2xl border border-border bg-surface p-3 shadow-soft transition-colors focus-within:border-border-strong">
          <textarea
            ref={box}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void ask();
              }
            }}
            rows={3}
            maxLength={2000}
            disabled={!!empty}
            placeholder={t("e.g. What overtemperature problems did the 5 kW inverter have?")}
            aria-label={t("Question")}
            className="w-full resize-none bg-transparent px-1.5 pt-1 text-[14.5px] leading-relaxed outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed"
          />
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
            <label className="flex items-center gap-2 text-[12.5px] text-fg-muted">
              <Switch checked={general} onCheckedChange={setGeneral} label={t("Include general engineering references")} />
              {t("Include general engineering references")}
            </label>
            <div className="flex items-center gap-3">
              <span className="hidden text-[11.5px] text-fg-subtle sm:inline">{t("Enter to ask · Shift+Enter for a new line")}</span>
              <Button variant="primary" onClick={() => void ask()} loading={busy} disabled={question.trim().length < 3 || !!empty}>
                <Send className="size-3.5" /> {t("Ask")}
              </Button>
            </div>
          </div>
        </div>

        {k.isError ? (
          <p className="flex items-center gap-2 text-[12.5px] text-danger">
            <CircleAlert className="size-3.5" /> {(k.error as Error).message}
          </p>
        ) : empty ? (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-[13px] text-warning">
            <CircleAlert className="size-4 shrink-0" />
            <span className="flex-1">{stats.processing ? t("This project's documents are still being processed. You can ask once they're ready.") : t("This project has no documents to search yet.")}</span>
            <Button size="sm" onClick={toSources}>
              {k.data?.canEdit ? t("Add documents") : t("See sources")}
            </Button>
          </div>
        ) : stats ? (
          <p className="flex items-center gap-1.5 text-[12px] text-fg-subtle">
            <ShieldCheck className="size-3.5" />
            {t("Searches {docs} and {pages}, only what you're allowed to open.", { docs: t.n(stats.ready, "{n} document", "{n} documents"), pages: t.n(stats.pages, "{n} page", "{n} pages") })}
          </p>
        ) : null}

        {answers.length === 0 ? (
          !empty && <HowItWorks />
        ) : (
          answers.map((a) => <AnswerCard key={a.key} answer={a} onCite={(n) => a.queryId && setOpen({ queryId: a.queryId, n })} onAgain={() => void ask(a.question)} busy={busy} />)
        )}
      </div>

      <aside className="min-w-0 lg:sticky lg:top-0 lg:self-start">
        <HistoryList projectId={projectId} onOpen={openPast} openIds={answers.map((a) => a.queryId)} />
      </aside>
      {open && <CitationDialog queryId={open.queryId} n={open.n} onClose={() => setOpen(null)} />}
    </div>
  );
}

function HowItWorks() {
  const t = useT();
  const items = [
    { icon: <Quote className="size-4" />, title: t("Cited answers"), text: t("Every claim points to the document, its version and page. Click a number to read the passage.") },
    { icon: <SearchX className="size-4" />, title: t("Honest when it's missing"), text: t("When the documents don't contain the answer, it says so instead of guessing.") },
    { icon: <ShieldCheck className="size-4" />, title: t("Only what you may open"), text: t("Answers use only passages from documents you're allowed to read.") },
  ];
  return (
    <div className="grid gap-3 pt-2 sm:grid-cols-3">
      {items.map((x) => (
        <div key={x.title} className="rounded-xl border border-dashed border-border p-4">
          <div className="mb-2 flex size-8 items-center justify-center rounded-lg bg-surface-2 text-fg-muted">{x.icon}</div>
          <div className="text-[13px] font-medium text-fg">{x.title}</div>
          <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">{x.text}</p>
        </div>
      ))}
    </div>
  );
}

function AnswerCard({ answer, onCite, onAgain, busy }: { answer: Answer; onCite: (n: number) => void; onAgain: () => void; busy: boolean }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const used = answer.citations.filter((c) => c.cited);
  const others = answer.citations.filter((c) => !c.cited);
  const done = answer.status !== "streaming";
  const copy = () => {
    void navigator.clipboard?.writeText(answer.text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <article className="animate-rise overflow-hidden rounded-2xl border border-border bg-surface" data-testid="knowledge-answer">
      <header className="flex items-start gap-3 border-b border-border bg-bg-subtle/50 px-5 py-3.5">
        <Search className="mt-0.5 size-4 shrink-0 text-fg-subtle" />
        <h2 className="min-w-0 flex-1 text-[14px] leading-snug font-medium text-fg">{answer.question}</h2>
        {answer.general && <Badge tone="accent">{t("+ general references")}</Badge>}
      </header>
      <div className="px-5 py-4">
        {answer.status === "error" ? (
          <p className="flex items-center gap-2 text-[13px] text-danger">
            <CircleAlert className="size-4 shrink-0" /> {answer.error}
          </p>
        ) : answer.status === "not_found" ? (
          <div className="flex items-start gap-3 rounded-xl bg-surface-2 px-4 py-3">
            <SearchX className="mt-0.5 size-4 shrink-0 text-fg-subtle" />
            <div>
              <div className="text-[13px] font-medium text-fg">{t("Not in the documents")}</div>
              <p className="mt-0.5 text-[13px] text-fg-muted">{answer.text}</p>
            </div>
          </div>
        ) : answer.text ? (
          <AnswerText text={answer.text} citations={answer.citations} onCite={onCite} />
        ) : (
          <div className="space-y-2">
            <p className="flex items-center gap-2 text-[13px] text-fg-subtle">
              <Loader2 className="size-3.5 animate-spin" /> {answer.citations.length ? t.n(answer.citations.length, "Found {n} passage, writing the answer…", "Found {n} passages, writing the answer…") : t("Searching the project's documents…")}
            </p>
            <Skeleton className="h-3 w-5/6" />
            <Skeleton className="h-3 w-2/3" />
          </div>
        )}
      </div>
      {done && answer.status !== "error" && (answer.citations.length > 0 || answer.status === "answered") && (
        <div className="border-t border-border px-5 py-4">
          {used.length > 0 && (
            <>
              <div className="mb-2 flex items-center gap-1.5 text-[11.5px] font-medium tracking-wide text-fg-subtle uppercase">
                <BookMarked className="size-3.5" /> {t("Sources cited")}
              </div>
              <CitationList items={used} onOpen={onCite} />
            </>
          )}
          {answer.status === "answered" && used.length === 0 && <p className="mb-2 text-[12px] text-warning">{t("The answer doesn't cite a passage: check it against the sources below.")}</p>}
          {others.length > 0 && (
            <details className="group mt-3">
              <summary className="flex cursor-pointer list-none items-center gap-1 text-[12px] text-fg-subtle hover:text-fg">
                <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
                {t.n(others.length, "{n} more passage was searched but not cited", "{n} more passages were searched but not cited")}
              </summary>
              <div className="mt-2">
                <CitationList items={others} onOpen={onCite} />
              </div>
            </details>
          )}
        </div>
      )}
      {done && (
        <footer className="flex gap-1 border-t border-border px-3 py-1.5">
          {answer.status === "answered" && answer.text && (
            <Button size="sm" variant="ghost" onClick={copy}>
              {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} {copied ? t("Copied") : t("Copy answer")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={onAgain} disabled={busy}>
            <RefreshCw className="size-3.5" /> {t("Ask again")}
          </Button>
        </footer>
      )}
    </article>
  );
}

function CitationList({ items, onOpen }: { items: KCitation[]; onOpen: (n: number) => void }) {
  const t = useT();
  return (
    <ul className="grid gap-2 sm:grid-cols-2">
      {items.map((c) =>
        c.unavailable ? (
          <li key={c.n} className="flex items-start gap-2 rounded-xl border border-dashed border-border px-3 py-2.5">
            <span className="mt-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-border text-[10.5px] text-fg-subtle">{c.n}</span>
            <span className="text-[12.5px] text-fg-subtle">{t("This source is no longer available to you.")}</span>
          </li>
        ) : (
          <li key={c.n}>
            <button onClick={() => onOpen(c.n)} className="flex h-full w-full items-start gap-2.5 rounded-xl border border-border px-3 py-2.5 text-left transition-colors hover:border-border-strong hover:bg-surface-2">
              <span className="mt-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border border-accent/40 bg-accent-soft text-[10.5px] font-medium text-accent">{c.n}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] text-fg">{c.name}</span>
                <span className="mt-0.5 flex flex-wrap items-center gap-1">
                  <Badge>v{c.version}</Badge>
                  {c.page && <Badge>{t("p. {page}", { page: c.page })}</Badge>}
                  {c.scope === "general" && <Badge tone="accent">{t("General reference")}</Badge>}
                </span>
                <span className="mt-1 line-clamp-2 text-[12px] leading-relaxed text-fg-subtle">{c.excerpt}</span>
              </span>
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function CitationDialog({ queryId, n, onClose }: { queryId: string; n: number; onClose: () => void }) {
  const t = useT();
  const q = useQuery({ queryKey: ["kcite", queryId, n], queryFn: () => get<KCitation & { content: string; superseded: boolean }>(`/api/knowledge/queries/${queryId}/citations/${n}`), retry: false });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={q.data ? q.data.name : t("Source")} description={q.data ? `${t("Version {v}", { v: q.data.version })}${q.data.page ? ` · ${t("Page {page}", { page: q.data.page })}` : ""}` : undefined} className="max-w-2xl">
      {q.isLoading ? (
        <Skeleton className="h-32" />
      ) : q.isError ? (
        <p className="text-[13px] text-danger">{(q.error as Error).message}</p>
      ) : q.data ? (
        <div>
          {q.data.superseded && <p className="mb-2 rounded-lg bg-warning-soft px-3 py-2 text-[12.5px] text-warning">{t("A newer version of this document has been uploaded since.")}</p>}
          <pre className="max-h-[60vh] overflow-y-auto rounded-lg bg-bg-subtle p-3 font-sans text-[13px] leading-relaxed whitespace-pre-wrap text-fg">{q.data.content}</pre>
          <button onClick={() => void navigator.clipboard?.writeText(q.data!.content)} className="mt-2 flex items-center gap-1 text-[12px] text-fg-subtle hover:text-fg">
            <Copy className="size-3.5" /> {t("Copy passage")}
          </button>
        </div>
      ) : null}
    </Dialog>
  );
}

/** The person's earlier questions in this project, beside the answers. */
function HistoryList({ projectId, onOpen, openIds }: { projectId: string; onOpen: (a: Omit<Answer, "key">) => void; openIds: (string | null)[] }) {
  const t = useT();
  const [all, setAll] = useState(false);
  const q = useQuery({ queryKey: ["knowledge-queries", projectId], queryFn: () => get<{ id: string; question: string; status: string; createdAt: string }[]>(`/api/knowledge/queries?projectId=${projectId}`) });
  const load = useMutation({
    mutationFn: (id: string) => get<{ id: string; question: string; answer: string; status: Answer["status"]; citations: KCitation[]; error: string | null }>(`/api/knowledge/queries/${id}`),
    onSuccess: (r) => onOpen({ queryId: r.id, question: r.question, text: r.answer, status: r.status, citations: r.citations, error: r.error ?? undefined }),
    onError: (e: Error) => toast.error(e.message),
  });
  const rows = q.data ?? [];
  const shown = all ? rows : rows.slice(0, 12);
  return (
    <div>
      <div className="mb-2 flex items-center gap-1.5 px-1 text-[11.5px] font-medium tracking-wide text-fg-subtle uppercase">
        <History className="size-3.5" /> {t("Recent questions")}
      </div>
      {q.isLoading ? (
        <Skeleton className="h-24" />
      ) : rows.length === 0 ? (
        <p className="px-1 text-[12.5px] leading-relaxed text-fg-subtle">{t("Your questions in this project are kept here, with their sources.")}</p>
      ) : (
        <ul className="space-y-0.5">
          {shown.map((x) => (
            <li key={x.id}>
              <button
                onClick={() => load.mutate(x.id)}
                disabled={load.isPending && load.variables === x.id}
                className={cn("group w-full rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-surface-2", openIds.includes(x.id) && "bg-surface-2")}
              >
                <span className="line-clamp-2 text-[13px] leading-snug text-fg-muted group-hover:text-fg">{x.question}</span>
                <span className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-fg-subtle">
                  {load.isPending && load.variables === x.id && <Loader2 className="size-3 animate-spin" />}
                  {timeAgo(x.createdAt, t)}
                  {x.status === "not_found" && <span>· {t("not in the documents")}</span>}
                  {x.status === "error" && <span className="text-danger">· {t("failed")}</span>}
                </span>
              </button>
            </li>
          ))}
          {rows.length > shown.length && (
            <li>
              <button onClick={() => setAll(true)} className="px-2.5 py-1.5 text-[12px] text-fg-subtle hover:text-fg">
                {t.n(rows.length - shown.length, "Show {n} more", "Show {n} more")}
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

function Sources({ projectId }: { projectId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const replace = useRef<string | null>(null);
  const [queue, setQueue] = useState<{ name: string; state: "waiting" | "uploading" | "done" | "failed"; error?: string }[]>([]);
  const [filter, setFilter] = useState("");
  const [dragging, setDragging] = useState(false);
  const k = useKnowledgeProject(projectId);
  const reindex = useMutation({
    mutationFn: (only: "all" | "failed") => post<{ queued: number }>(`/api/knowledge/projects/${projectId}/reindex`, { only }),
    onSuccess: (r) => {
      toast(t.n(r.queued, "{n} document is being processed again", "{n} documents are being processed again"));
      qc.invalidateQueries({ queryKey: ["knowledge-project", projectId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  // Many files: one after another, so a large batch doesn't overwhelm the server; failures are listed.
  const upload = async (files: File[]) => {
    const replaces = replace.current;
    replace.current = null;
    setQueue((q) => [...q, ...files.map((f) => ({ name: f.name, state: "waiting" as const }))]);
    for (const f of files) {
      setQueue((q) => q.map((x) => (x.name === f.name && x.state === "waiting" ? { ...x, state: "uploading" } : x)));
      const form = new FormData();
      if (replaces) form.append("replaces", replaces);
      form.append("file", f);
      const res = await fetch(`/api/projects/${projectId}/sources/upload`, { method: "POST", credentials: "include", body: form });
      const d = await res.json().catch(() => ({}));
      setQueue((q) => q.map((x) => (x.name === f.name && x.state === "uploading" ? { ...x, state: res.ok ? "done" : "failed", error: res.ok ? undefined : d.error } : x)));
      qc.invalidateQueries({ queryKey: ["knowledge-project", projectId] });
    }
    setTimeout(() => setQueue((q) => q.filter((x) => x.state === "failed")), 3000);
  };

  if (k.isLoading) return <Skeleton className="h-40" />;
  if (k.isError || !k.data)
    return <EmptyState icon={<CircleAlert className="size-5" />} title={t("The sources couldn't be loaded")} description={(k.error as Error | null)?.message} action={<Button onClick={() => void k.refetch()}>{t("Try again")}</Button>} />;
  const { stats, sources, canEdit } = k.data;
  const current = sources.filter((s) => !s.supersededById);
  const old = sources.filter((s) => s.supersededById);
  const f = filter.trim().toLowerCase();
  const shown = f ? current.filter((s) => s.name.toLowerCase().includes(f)) : current;
  const drop = canEdit
    ? {
        onDragOver: (e: DragEvent) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length) void upload(Array.from(e.dataTransfer.files));
        },
      }
    : {};
  const stat = (label: string, v: number | string, tone?: string) => (
    <div className="flex items-baseline gap-1.5">
      <span className={cn("font-mono text-[15px] text-fg tabular-nums", tone)}>{v}</span>
      <span className="text-[12px] text-fg-subtle">{label}</span>
    </div>
  );
  return (
    <div className="space-y-4" {...drop}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
          {stat(t("documents"), stats.documents)}
          {stat(t("pages"), stats.pages.toLocaleString())}
          {stat(t("passages"), stats.chunks.toLocaleString())}
          {stats.processing > 0 && (
            <span className="flex items-center gap-1 text-[12px] text-fg-muted">
              <Loader2 className="size-3 animate-spin" /> {t.n(stats.processing, "{n} processing", "{n} processing")}
            </span>
          )}
          {stats.failed > 0 && <span className="text-[12px] text-danger">{t.n(stats.failed, "{n} failed", "{n} failed")}</span>}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {stats.failed > 0 && (
              <Button variant="ghost" onClick={() => reindex.mutate("failed")}>
                {t("Retry failed")}
              </Button>
            )}
            <Tooltip content={t("Process every document again (after changing the embedding model, say).")}>
              <Button onClick={() => reindex.mutate("all")} loading={reindex.isPending} disabled={!current.length}>
                <RefreshCw className="size-3.5" /> {t("Reindex all")}
              </Button>
            </Tooltip>
            <Button variant="primary" onClick={() => input.current?.click()}>
              <Upload className="size-3.5" /> {t("Upload documents")}
            </Button>
            <input
              ref={input}
              type="file"
              multiple
              accept={ACCEPT}
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void upload(Array.from(e.target.files));
                e.target.value = "";
              }}
            />
          </div>
        )}
      </div>

      {queue.length > 0 && (
        <div className="rounded-xl border border-border bg-surface">
          {queue.map((x, i) => (
            <div key={`${x.name}-${i}`} className="flex items-center gap-2 border-b border-border px-4 py-2 text-[12.5px] last:border-0">
              {x.state === "uploading" ? <Loader2 className="size-3.5 animate-spin" /> : x.state === "failed" ? <CircleAlert className="size-3.5 text-danger" /> : x.state === "done" ? <Check className="size-3.5 text-success" /> : <FileUp className="size-3.5 text-fg-subtle" />}
              <span className="flex-1 truncate">{x.name}</span>
              <span className={cn("text-fg-subtle", x.state === "failed" && "text-danger")}>{x.state === "failed" ? x.error : x.state === "done" ? t("Uploaded") : x.state === "uploading" ? t("Uploading…") : t("Waiting")}</span>
            </div>
          ))}
        </div>
      )}

      {current.length === 0 ? (
        canEdit ? (
          <button
            onClick={() => input.current?.click()}
            className={cn("flex w-full flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-14 text-center transition-colors", dragging ? "border-accent bg-accent-soft" : "border-border hover:border-border-strong hover:bg-surface")}
          >
            <div className="mb-3 flex size-11 items-center justify-center rounded-xl border border-border bg-surface-2 text-fg-muted">
              <Upload className="size-5" />
            </div>
            <span className="text-[15px] font-medium text-fg">{t("Drop documents here, or click to choose")}</span>
            <span className="mt-1.5 max-w-sm text-sm text-fg-muted">{t("Upload reports, specs, test logs and notes. Only members of this project can search them.")}</span>
          </button>
        ) : (
          <EmptyState icon={<FileText className="size-5" />} title={t("No documents in this project yet")} />
        )
      ) : (
        <div className={cn("relative overflow-hidden rounded-xl border bg-surface transition-colors", dragging ? "border-accent" : "border-border")}>
          {dragging && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-accent-soft/90 text-[14px] font-medium text-accent">
              <Upload className="mr-2 size-4" /> {t("Drop to upload")}
            </div>
          )}
          {current.length > 6 && (
            <div className="border-b border-border p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
                <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("Filter documents")} aria-label={t("Filter documents")} className="h-8 border-0 bg-transparent pl-8 shadow-none" />
              </div>
            </div>
          )}
          {shown.length === 0 && <p className="px-4 py-6 text-center text-[13px] text-fg-subtle">{t("No document matches “{q}”.", { q: filter.trim() })}</p>}
          {shown.map((s) => (
            <div key={s.id} className="group flex items-center gap-3 border-b border-border px-4 py-3 last:border-0">
              <div className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg", s.status === "failed" ? "bg-danger-soft text-danger" : "bg-surface-2 text-fg-subtle")}>
                {s.status === "processing" ? <Loader2 className="size-4 animate-spin" /> : s.status === "failed" ? <CircleAlert className="size-4" /> : <FileText className="size-4" />}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="truncate text-[13.5px] text-fg">{s.name}</span>
                  <Badge>v{s.version}</Badge>
                  {s.duplicateOf && <Badge tone="warning">{t("Duplicate of another source")}</Badge>}
                  {s.status === "ready" && !s.embedded && (
                    <Tooltip content={t("Found by keywords only: the workspace has no embedding model, or it was down.")}>
                      <span>
                        <Badge>{t("keywords only")}</Badge>
                      </span>
                    </Tooltip>
                  )}
                </div>
                <div className="mt-0.5 text-[12px] text-fg-subtle">
                  {s.status === "processing" ? (
                    t("Processing…")
                  ) : s.status === "failed" ? (
                    <span className="text-danger">{s.error}</span>
                  ) : (
                    <>
                      {formatBytes(s.sizeBytes)}
                      {s.pageCount ? ` · ${t.n(s.pageCount, "{n} page", "{n} pages")}` : ""}
                      {s.chunkCount ? ` · ${t.n(s.chunkCount, "{n} passage", "{n} passages")}` : ""}
                      {` · ${timeAgo(s.addedAt, t)}`}
                    </>
                  )}
                </div>
              </div>
              {canEdit && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="opacity-70 group-hover:opacity-100"
                  onClick={() => {
                    replace.current = s.id;
                    input.current?.click();
                  }}
                >
                  {t("New version")}
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      <p className="text-[12px] text-fg-subtle">{t("Clean, selectable text works best. Scanned pages go through OCR but can extract badly; keep drawings and dense tables out of the first corpus.")}</p>
      {old.length > 0 && (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1 text-[12.5px] text-fg-subtle hover:text-fg">
            <ChevronDown className="size-3.5 transition-transform group-open:rotate-180" />
            {t.n(old.length, "{n} older version, left out of answers", "{n} older versions, left out of answers")}
          </summary>
          <ul className="mt-2 space-y-1 pl-5 text-[12.5px] text-fg-muted">
            {old.map((s) => (
              <li key={s.id}>
                {s.name} · v{s.version}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function References() {
  const t = useT();
  const { me, workspace, workspaceId } = useSession();
  const qc = useQueryClient();
  const [filter, setFilter] = useState("");
  const canCurate = me.isAdmin || workspace?.role === "admin";
  const refs = useQuery({ queryKey: ["knowledge-refs", workspaceId], queryFn: () => get<{ id: string; name: string; status: string; pageCount: number | null; version: number }[]>(`/api/knowledge/references?workspaceId=${workspaceId}`) });
  const library = useQuery({
    queryKey: ["documents", workspaceId],
    queryFn: () => get<{ id: string; name: string; scope: string; status: string; ownerId: string | null }[]>(`/api/documents?workspaceId=${workspaceId}`),
    enabled: canCurate,
  });
  const toggle = useMutation({
    mutationFn: ({ id, reference }: { id: string; reference: boolean }) => put(`/api/knowledge/references/${id}`, { reference }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["knowledge-refs", workspaceId] });
      qc.invalidateQueries({ queryKey: ["documents", workspaceId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const ids = useMemo(() => new Set((refs.data ?? []).map((r) => r.id)), [refs.data]);
  const f = filter.trim().toLowerCase();
  const addable = (library.data ?? []).filter((d) => !ids.has(d.id) && d.status === "ready" && (!f || d.name.toLowerCase().includes(f)));
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div>
        <h3 className="text-[14px] font-medium text-fg">{t("Shared references")}</h3>
        <p className="mt-1 mb-3 text-[12.5px] leading-relaxed text-fg-subtle">
          {t("Shared engineering references (textbooks, standards, application notes) that every member can search, when they ask with “Include general engineering references”. Project documents never appear here.")}
        </p>
        <div className="overflow-hidden rounded-xl border border-border bg-surface">
          {refs.isLoading ? (
            <Skeleton className="m-4 h-10" />
          ) : refs.isError ? (
            <p className="px-4 py-6 text-[13px] text-danger">{(refs.error as Error).message}</p>
          ) : !refs.data?.length ? (
            <EmptyState icon={<BookMarked className="size-5" />} title={t("No general references yet")} description={canCurate ? t("Add documents from the workspace library.") : t("Workspace admins add them from the document library.")} />
          ) : (
            refs.data.map((r) => (
              <div key={r.id} className="flex items-center gap-3 border-b border-border px-4 py-2.5 last:border-0">
                <BookMarked className="size-4 shrink-0 text-accent" />
                <span className="flex-1 truncate text-[13.5px]">{r.name}</span>
                {r.pageCount ? <span className="text-[12px] text-fg-subtle">{t.n(r.pageCount, "{n} page", "{n} pages")}</span> : null}
                {canCurate && (
                  <Button size="sm" variant="ghost" onClick={() => toggle.mutate({ id: r.id, reference: false })}>
                    {t("Remove")}
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      </div>
      {canCurate && (
        <div>
          <h3 className="text-[14px] font-medium text-fg">{t("Add from the document library")}</h3>
          <p className="mt-1 mb-3 text-[12.5px] text-fg-subtle">{t("Ready documents of this workspace. A private one becomes shared when added.")}</p>
          <div className="overflow-hidden rounded-xl border border-border bg-surface">
            <div className="border-b border-border p-2">
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-fg-subtle" />
                <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("Filter documents")} aria-label={t("Filter documents")} className="h-8 border-0 bg-transparent pl-8 shadow-none" />
              </div>
            </div>
            <div className="max-h-96 overflow-y-auto">
              {library.isLoading ? (
                <Skeleton className="m-4 h-10" />
              ) : addable.length === 0 ? (
                <p className="px-4 py-6 text-center text-[13px] text-fg-subtle">{f ? t("No document matches “{q}”.", { q: filter.trim() }) : t("Every ready document is already a reference.")}</p>
              ) : (
                addable.map((d) => (
                  <div key={d.id} className="flex items-center gap-3 border-b border-border px-4 py-2 last:border-0">
                    <FileText className="size-4 shrink-0 text-fg-subtle" />
                    <span className="flex-1 truncate text-[13px]">{d.name}</span>
                    {d.scope !== "workspace" && <Badge>{t("becomes shared")}</Badge>}
                    <Button size="sm" onClick={() => toggle.mutate({ id: d.id, reference: true })}>
                      {t("Add")}
                    </Button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
