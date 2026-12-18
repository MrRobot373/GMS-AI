"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookMarked,
  Check,
  ChevronDown,
  CircleAlert,
  FileText,
  FileUp,
  Library,
  Loader2,
  RefreshCw,
  Search,
  Upload,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { toast } from "sonner";
import { useSession } from "@/components/app/session";
import { ACCEPT } from "@/components/documents/use-documents";
import { ProjectIcon, useProjects } from "@/components/projects/projects";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Badge, EmptyState, Tooltip } from "@/components/ui/misc";
import { Menu, MenuContent, MenuItem, MenuLabel, MenuTrigger } from "@/components/ui/overlay";
import { Skeleton } from "@/components/ui/spinner";
import { useT } from "@/i18n";
import { formatBytes, get, post, put } from "@/lib/api";
import { cn } from "@/lib/cn";
import { timeAgo } from "@/lib/format";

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
/** The Knowledge tabs of the Documents page. */
export type KnowledgeTab = "sources" | "references";


const useKnowledgeProject = (projectId: string) =>
  useQuery({
    queryKey: ["knowledge-project", projectId],
    queryFn: () => get<KnowledgeProject>(`/api/knowledge/projects/${projectId}`),
    enabled: !!projectId,
    refetchInterval: (q) => (q.state.data?.stats.processing ? 2000 : false),
    retry: false,
  });

/**
 * Knowledge, shown in the Documents page: ask a project's documents (answers cite the document, version and page),
 * the project's sources, and the workspace's general references.
 */
export function KnowledgeSection({ tab }: { tab: KnowledgeTab }) {
  const t = useT();
  const { workspaceId } = useSession();
  const projects = useProjects(workspaceId);
  const search = useSearchParams();
  const router = useRouter();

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
  const choose = (id: string) => router.replace(`/app/documents?tab=${tab}&project=${id}`, { scroll: false });

  if (tab === "references") return <References />;
  if (projects.isLoading) return <Skeleton className="h-40" />;
  if (!projectId)
    return (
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
    );
  return (
    <>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-[13px] text-fg-subtle">{t("A project's documents: how each was read, its versions, and new uploads. To ask them, turn on Knowledge in the project's chat.")}</p>
        {current && (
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
      <Sources projectId={projectId} />
    </>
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
