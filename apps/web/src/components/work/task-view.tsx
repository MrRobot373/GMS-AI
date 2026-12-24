"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookmarkPlus,
  Bot,
  ChevronRight,
  CircleCheck,
  Circle,
  ClipboardCheck,
  Code2,
  Download,
  Eye,
  FilePen,
  FileText,
  FolderOpen,
  Globe,
  Layers,
  ListChecks,
  Loader2,
  MessageCircleQuestion,
  MoreHorizontal,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Plug,
  Search,
  Share2,
  ShieldAlert,
  Sparkles,
  Terminal,
  Trash2,
  TriangleAlert,
  Upload,
  Workflow,
  XCircle,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { TopBar, TopBarButton } from "@/components/app/frame";
import { useSession } from "@/components/app/session";
import { Markdown } from "@/components/chat/markdown";
import { FileIcon } from "@/components/documents/use-documents";
import { ProjectIcon } from "@/components/projects/projects";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { AppLogo } from "@/components/org-logo";
import { Tooltip } from "@/components/ui/misc";
import { Dialog, Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import { Skeleton } from "@/components/ui/spinner";
import { ApiError, del, formatBytes, get, patch, post, readSse } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatTokens, routingReason, timeAgo, TIER_NAMES } from "@/lib/format";
import { ACTIVE, describeCall, type ChecklistItem, type TaskStatus, type WorkEvent, type WorkFile, type WorkTaskDetail, type WorkVerification } from "@/lib/work";
import { FolderChanges } from "./folder-changes";
import { FileViewer } from "./file-viewer";
import { StatusPill, WorkComposer, type WorkComposerHandle } from "./parts";
import { useT } from "@/i18n";

/* ───────────── Timeline model ───────────── */

interface Step {
  callId: string;
  name: string;
  args: any;
  /** `exitCode`: a command that exited non-zero. `notRun`: why the call was refused before it ran. */
  result?: { text: string; isError: boolean; exitCode?: number; notRun?: string };
  approval?: Approval;
}
/** A person's decision on an approval; for the agent's question, their answers (one list per question). */
type OnDecide = (id: string, d: "approve" | "reject", answers?: string[][]) => void;
interface Approval {
  id: string;
  toolName: string;
  reason: string | null;
  detail: Record<string, any> | null;
  status: "pending" | "approved" | "rejected" | "expired";
}
type Item =
  | { kind: "user"; key: string; text: string }
  | { kind: "assistant"; key: string; text: string }
  | { kind: "steps"; key: string; steps: Step[] }
  | { kind: "approval"; key: string; approval: Approval }
  | { kind: "error"; key: string; text: string }
  | { kind: "stopped"; key: string }
  /** Older steps were condensed to make room in the model's context window. */
  | { kind: "compacted"; key: string; summary: string; steps: number; tokens: number; reinjected?: string[]; notes?: boolean }
  /** The window couldn't be freed, so the agent started over from the work so far. */
  | { kind: "restarted"; key: string }
  /** The independent review: its automatic checks, its start and what it found. */
  | { kind: "review"; key: string; state: "checks" | "started" | "done"; round: number; reviewTaskId?: string; model?: string; failed: string[]; untested: string[]; passed: number }
  /** What the review found when the task ended. */
  | { kind: "verification"; key: string; v: WorkVerification }
  /** A big brief is built stage by stage, each in a fresh session. */
  | { kind: "stage"; key: string; state: "started" | "checks" | "done"; n: number; total: number; name: string; failed: string[] };

function buildTimeline(events: WorkEvent[]) {
  const items: Item[] = [];
  const steps = new Map<string, Step>();
  const approvals = new Map<string, Approval>();
  let plan: { content: string; status: string }[] = [];
  let status: TaskStatus | null = null;
  let checklist: ChecklistItem[] = [];
  for (const e of events) {
    const d = e.data;
    switch (e.kind) {
      case "user":
        items.push({ kind: "user", key: `u${e.seq}`, text: d.text });
        break;
      case "assistant":
        if (d.text) items.push({ kind: "assistant", key: `a${e.seq}`, text: d.text });
        break;
      case "tool_call": {
        const step: Step = { callId: d.callId, name: d.name, args: d.args };
        steps.set(d.callId, step);
        const last = items.at(-1);
        if (last?.kind === "steps") last.steps.push(step);
        else items.push({ kind: "steps", key: `s${e.seq}`, steps: [step] });
        break;
      }
      case "tool_result": {
        const step = steps.get(d.callId);
        if (step) step.result = { text: d.text, isError: d.isError, exitCode: d.exitCode, notRun: d.notRun };
        break;
      }
      case "approval": {
        const existing = approvals.get(d.id);
        if (existing) {
          existing.status = d.status;
          if (d.detail) existing.detail = d.detail;
          break;
        }
        const a: Approval = { id: d.id, toolName: d.toolName, reason: d.reason, detail: d.detail, status: d.status };
        approvals.set(d.id, a);
        const step = d.callId ? steps.get(d.callId) : undefined;
        if (step) step.approval = a;
        else items.push({ kind: "approval", key: `p${e.seq}`, approval: a });
        break;
      }
      case "plan":
        plan = d.items ?? [];
        break;
      case "acceptance":
        checklist = d.items ?? [];
        break;
      case "review":
        items.push({ kind: "review", key: `v${e.seq}`, state: d.state, round: d.round ?? 1, reviewTaskId: d.reviewTaskId, model: d.model, failed: d.failed ?? [], untested: d.untested ?? [], passed: d.passed ?? 0 });
        break;
      case "verification":
        items.push({ kind: "verification", key: `f${e.seq}`, v: d as WorkVerification });
        break;
      case "stage":
        items.push({ kind: "stage", key: `g${e.seq}`, state: d.state, n: d.n ?? 1, total: d.total ?? 1, name: d.name ?? "", failed: d.failed ?? [] });
        break;
      case "context":
        if (d.compacted) items.push({ kind: "compacted", key: `x${e.seq}`, summary: d.summary ?? "", steps: d.steps ?? 0, tokens: d.tokens ?? 0 });
        if (d.restarted) items.push({ kind: "restarted", key: `r${e.seq}` });
        if (Array.isArray(d.reinjected)) {
          const note = items.findLast((i) => i.kind === "compacted");
          if (note?.kind === "compacted") {
            note.reinjected = d.reinjected;
            note.notes = !!d.notes;
          }
        }
        break;
      case "status":
        status = d.status;
        if (d.status === "failed" && d.error) items.push({ kind: "error", key: `e${e.seq}`, text: d.error });
        if (d.status === "cancelled") items.push({ kind: "stopped", key: `c${e.seq}` });
        break;
    }
  }
  return { items, plan, status, checklist };
}

function toolIcon(name: string) {
  if (name.startsWith("mcp__")) return Plug;
  if (name === "bash" || name === "pwsh") return Terminal;
  if (name === "write" || name === "edit" || name === "str_replace_editor") return FilePen;
  if (name === "read" || name === "read_image") return FileText;
  if (name === "glob" || name === "grep") return Search;
  if (name === "web_search" || name === "web_fetch" || name.startsWith("browser_")) return Globe;
  if (name === "skill") return Sparkles;
  if (name === "todo_write") return ListChecks;
  if (name.startsWith("subagent")) return Bot;
  return ChevronRight;
}

/* ───────────── Task view ───────────── */

/** Set when someone else's task (shared to a project) is open: their name, for "waiting for …". */
const ReadOnly = createContext<string | null>(null);

export function TaskView({ taskId }: { taskId: string }) {
  const t = useT();
  const { workspaceId } = useSession();
  const router = useRouter();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: ["work-task", taskId], queryFn: () => get<WorkTaskDetail>(`/api/work/tasks/${taskId}`) });
  const files = useQuery({ queryKey: ["work-files", taskId], queryFn: () => get<{ files: WorkFile[]; truncated: boolean }>(`/api/work/tasks/${taskId}/files`) });
  const [events, setEvents] = useState<WorkEvent[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState("");
  // The context meter: the latest model request's size against the window (like Claude Code's /context).
  const [context, setContext] = useState<{ used: number; window: number } | null>(null);
  useEffect(() => {
    if (detail.data?.context) setContext(detail.data.context);
  }, [detail.data?.context]);
  const [input, setInput] = useState("");
  const [panel, setPanel] = useState<"progress" | "files" | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  // Files open in the viewer (tabs), the one shown, and whether the viewer is widened over the conversation.
  const [openFiles, setOpenFiles] = useState<string[]>([]);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [viewerWide, setViewerWide] = useState(false);
  const openFile = (path: string) => {
    setOpenFiles((o) => (o.includes(path) ? o : [...o, path]));
    setActiveFile(path);
  };
  const closeFile = (path: string) => {
    setOpenFiles((o) => {
      const next = o.filter((p) => p !== path);
      setActiveFile((a) => (a === path ? (next[Math.max(0, o.indexOf(path) - 1)] ?? null) : a));
      if (!next.length) setViewerWide(false);
      return next;
    });
  };
  const viewing = openFiles.length > 0;
  const [confirmDelete, setConfirmDelete] = useState(false);
  const afterRef = useRef(0);
  const loadedRef = useRef<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const composerRef = useRef<WorkComposerHandle>(null);
  const uploadRef = useRef<HTMLInputElement>(null);

  // Wide screens open the side panel by default.
  useEffect(() => {
    if (window.matchMedia("(min-width: 1280px)").matches) setPanel("progress");
  }, []);

  // Seed the timeline from the first load of this task.
  useEffect(() => {
    if (!detail.data || loadedRef.current === taskId) return;
    loadedRef.current = taskId;
    setEvents(detail.data.events);
    afterRef.current = detail.data.events.at(-1)?.seq ?? 0;
    setDraft("");
  }, [detail.data, taskId]);

  // Follow the live stream (reconnects; replays anything missed by sequence number).
  const ready = !!detail.data && loadedRef.current === taskId;
  useEffect(() => {
    if (!ready) return;
    let stopped = false;
    const ac = new AbortController();
    const refreshMeta = () => {
      void qc.invalidateQueries({ queryKey: ["work-task", taskId] });
      void qc.invalidateQueries({ queryKey: ["work-tasks", workspaceId] });
      void qc.invalidateQueries({ queryKey: ["work-approvals", workspaceId] });
    };
    (async () => {
      while (!stopped) {
        try {
          const res = await fetch(`/api/work/tasks/${taskId}/stream?after=${afterRef.current}`, { credentials: "include", signal: ac.signal });
          if (!res.ok) throw new Error(String(res.status));
          for await (const ev of readSse(res)) {
            if (ev.event === "event") {
              const e = ev.data as WorkEvent;
              if (e.seq <= afterRef.current) continue;
              afterRef.current = e.seq;
              setEvents((prev) => [...prev, e]);
              if (e.kind === "assistant" || e.kind === "tool_call") {
                setDraft("");
                setThinking("");
              }
              if (e.kind === "status" || e.kind === "approval") refreshMeta();
              if (e.kind === "tool_result") void qc.invalidateQueries({ queryKey: ["work-files", taskId] });
            } else if (ev.event === "delta") {
              setDraft((d) => d + ev.data.text);
            } else if (ev.event === "reasoning") {
              setThinking((t) => (t + ev.data.text).slice(-2000));
            } else if (ev.event === "context") {
              setContext(ev.data as { used: number; window: number });
            } else if (ev.event === "files") {
              void qc.invalidateQueries({ queryKey: ["work-files", taskId] });
            }
          }
        } catch {
          /* reconnect below */
        }
        if (stopped) break;
        await new Promise((r) => setTimeout(r, 1500));
      }
    })();
    return () => {
      stopped = true;
      ac.abort();
    };
  }, [ready, taskId, qc, workspaceId]);

  const { items, plan, status: liveStatus, checklist } = useMemo(() => buildTimeline(events), [events]);
  const task = detail.data?.task;
  const status: TaskStatus = liveStatus ?? task?.status ?? "queued";
  // The latest answer, which can be saved to the task's project.
  const lastAnswerKey = items.findLast((i) => i.kind === "assistant")?.key;
  const active = ACTIVE.includes(status);

  // Keep the newest step in view unless the person scrolled up.
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [items.length, draft, status]);

  const own = detail.data?.own ?? true;
  const proj = detail.data?.project ?? null;
  // A Code task works in the person's Code workspace: its files are there (changed in the editor).
  const code = detail.data?.code ?? null;
  const workFolder = detail.data?.workFolder ?? null;

  const send = useMutation({
    mutationFn: (prompt: string) => post(`/api/work/tasks/${taskId}/messages`, { prompt }),
    onMutate: () => {
      stickRef.current = true;
      setInput("");
    },
    onError: (e: Error, prompt) => {
      setInput(prompt);
      toast.error(e instanceof ApiError && e.code === "quota_exceeded" ? t("You've used your token allowance for this period.") : e.message);
    },
  });
  const stop = useMutation({
    mutationFn: () => post(`/api/work/tasks/${taskId}/cancel`),
    onError: (e: Error) => toast.error(e.message),
  });
  const decide = useMutation({
    mutationFn: ({ id, decision, answers }: { id: string; decision: "approve" | "reject"; answers?: string[][] }) => post(`/api/work/approvals/${id}`, { decision, answers }),
    onError: (e: Error) => toast.error(e.message),
    onSettled: () => qc.invalidateQueries({ queryKey: ["work-approvals", workspaceId] }),
  });
  const update = useMutation({
    mutationFn: (body: { title?: string; pinned?: boolean; sharedToProject?: boolean }) => patch(`/api/work/tasks/${taskId}`, body),
    onSuccess: (_d, body) => {
      void qc.invalidateQueries({ queryKey: ["work-task", taskId] });
      void qc.invalidateQueries({ queryKey: ["work-tasks", workspaceId] });
      if (body.sharedToProject !== undefined) {
        if (proj) void qc.invalidateQueries({ queryKey: ["project", proj.id] });
        toast(body.sharedToProject ? (proj ? t("Shared to {project}", { project: proj.name }) : t("Shared to the project")) : t("No longer shared to the project"));
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });
  // Results back into the project: a file from the folder, or an answer as a saved answer.
  const saveFile = useMutation({
    mutationFn: (path: string) => post<{ name: string }>(`/api/work/tasks/${taskId}/save-to-project`, { path }),
    onSuccess: (d) => {
      if (proj) void qc.invalidateQueries({ queryKey: ["project", proj.id] });
      toast.success(proj ? t("Saved {file} to {project}", { file: d.name, project: proj.name }) : t("Saved {file} to the project", { file: d.name }));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const saveAnswer = useMutation({
    mutationFn: (text: string) => post(`/api/projects/${proj!.id}/sources/note`, { title: detail.data?.task.title ?? "Task result", content: text, kind: "answer" }),
    onSuccess: () => {
      if (proj) void qc.invalidateQueries({ queryKey: ["project", proj.id] });
      toast.success(proj ? t("Saved to {project}", { project: proj.name }) : t("Saved to the project"));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: () => del(`/api/work/tasks/${taskId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["work-tasks", workspaceId] });
      toast(t("Task deleted"));
      router.push(task?.engine === "claude" ? "/app/work/super" : task?.engine === "agent" ? "/app/work/agent" : task?.engine === "computer" ? "/app/work/computer" : "/app/work");
    },
  });
  const upload = async (list: File[]) => {
    for (const f of list) {
      const form = new FormData();
      form.append("file", f);
      const res = await fetch(`/api/work/tasks/${taskId}/files`, { method: "POST", body: form, credentials: "include" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        toast.error(d.error ?? t("Couldn't add {name}", { name: f.name }));
      }
    }
    void qc.invalidateQueries({ queryKey: ["work-files", taskId] });
    toast.success(list.length === 1 ? t("Added {file} to the task folder", { file: list[0]!.name }) : t.n(list.length, "Added {n} file to the task folder", "Added {n} files to the task folder"));
    setPanel("files");
  };

  if (detail.error) {
    return (
      <div className="flex h-full flex-col">
        <TopBar icon={<Workflow />} title={t("Work AI")} />
        <div className="flex flex-1 items-center justify-center text-[13px] text-fg-subtle">{t("This task doesn't exist or was deleted.")}</div>
      </div>
    );
  }

  const fileCount = files.data?.files.length ?? 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar
        icon={<Workflow />}
        title={
          <span className="flex min-w-0 items-center gap-2.5">
            {proj && (
              <Link href={`/app/projects/${proj.id}`} className="hidden shrink-0 items-center gap-1.5 text-fg-subtle hover:text-fg sm:flex" data-testid="task-project">
                <ProjectIcon color={proj.color} className="size-3.5" />
                <span className="max-w-40 truncate">{proj.name}</span>
                <span>/</span>
              </Link>
            )}
            <span className="truncate" data-testid="task-title">{task?.title ?? t("Task")}</span>
            {task && <StatusPill status={status} />}
            {(task?.engine === "claude" || task?.engine === "agent" || task?.engine === "computer") && (
              <span className="shrink-0 rounded-full border border-border px-2 py-px text-[11px] text-fg-subtle" data-testid="engine-badge">
                {task.engine === "claude" ? t("Super AI") : task.engine === "agent" ? t("Agent AI") : t("Computer AI")}
              </span>
            )}
            {task?.routing && (
              <Tooltip
                content={
                  task.routing.thinking
                    ? t("Auto picked the {tier} model: {reason}, with thinking on.", { tier: t(TIER_NAMES[task.routing.tier]).toLowerCase(), reason: routingReason(task.routing.reason, t) })
                    : t("Auto picked the {tier} model: {reason}.", { tier: t(TIER_NAMES[task.routing.tier]).toLowerCase(), reason: routingReason(task.routing.reason, t) })
                }
              >
                <span className="hidden shrink-0 items-center gap-1 rounded-full bg-surface-2 px-1.5 py-px text-[11px] text-fg-muted sm:inline-flex" data-testid="task-routed">
                  <Sparkles className="size-3 text-accent" />
                  {t("Auto · {tier}", { tier: t(TIER_NAMES[task.routing.tier]).toLowerCase() })}
                </span>
              </Tooltip>
            )}
          </span>
        }
        actions={
          <>
            <TopBarButton onClick={() => setPanel((p) => (p === "files" ? null : "files"))} data-testid="files-toggle">
              <FolderOpen /> <span className="hidden sm:inline">{t("Files")}</span>
              {fileCount > 0 && <span className="text-fg-subtle tabular-nums">{fileCount}</span>}
            </TopBarButton>
            <Tooltip content={panel ? "Hide panel" : "Show progress"}>
              <TopBarButton aria-label={t("Toggle panel")} onClick={() => setPanel((p) => (p ? null : "progress"))}>
                <PanelRight />
              </TopBarButton>
            </Tooltip>
            {own && (
              <Menu>
                <MenuTrigger asChild>
                  <TopBarButton aria-label={t("Task options")}>
                    <MoreHorizontal />
                  </TopBarButton>
                </MenuTrigger>
                <MenuContent align="end" className="min-w-44">
                  <MenuItem
                    icon={<Pencil />}
                    onSelect={() => {
                      setNewTitle(task?.title ?? "");
                      setRenaming(true);
                    }}
                  >
                    {t("Rename")}
                  </MenuItem>
                  <MenuItem icon={task?.pinned ? <PinOff /> : <Pin />} onSelect={() => update.mutate({ pinned: !task?.pinned })}>
                    {task?.pinned ? t("Unpin") : t("Pin")}
                  </MenuItem>
                  {!code && <MenuItem icon={<Upload />} onSelect={() => uploadRef.current?.click()}>{t("Add files")}</MenuItem>}
                  {task?.projectId && proj && (
                    <MenuItem icon={<Share2 />} onSelect={() => update.mutate({ sharedToProject: !task.sharedToProject })}>
                      {task.sharedToProject ? t("Stop sharing to project") : t("Share to project")}
                    </MenuItem>
                  )}
                  <MenuSeparator />
                  <MenuItem icon={<Trash2 />} danger onSelect={() => setConfirmDelete(true)}>{t("Delete task")}</MenuItem>
                </MenuContent>
              </Menu>
            )}
          </>
        }
      />
      <input
        ref={uploadRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          const list = [...(e.target.files ?? [])];
          if (list.length) void upload(list);
          e.target.value = "";
        }}
      />

      <div className="relative flex min-h-0 flex-1">
        {/* Timeline */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
            }}
            className="min-h-0 flex-1 overflow-y-auto"
          >
            {!ready ? (
              <div className="mx-auto max-w-[760px] space-y-4 px-4 pt-10 sm:px-6">
                <Skeleton className="h-14 w-full rounded-xl" />
                <Skeleton className="h-3.5 w-2/3" />
                <Skeleton className="h-3.5 w-1/2" />
              </div>
            ) : (
              <div className="mx-auto max-w-[760px] px-4 pt-8 pb-10 sm:px-6" data-testid="timeline">
                <ReadOnly.Provider value={own ? null : (detail.data?.ownerName ?? "its owner")}>
                  {items.map((it) => (
                    <TimelineItem
                      key={it.key}
                      item={it}
                      taskId={taskId}
                      active={active}
                      onDecide={(id, decision, answers) => decide.mutate({ id, decision, answers })}
                      deciding={decide.isPending ? decide.variables?.id : undefined}
                      onSaveAnswer={proj?.canEdit && !active && it.key === lastAnswerKey ? (text) => saveAnswer.mutate(text) : undefined}
                    />
                  ))}
                </ReadOnly.Provider>
                {active && <Working status={status} draft={draft} thinking={thinking} />}
              </div>
            )}
          </div>
          <div className="px-4 pb-3 sm:px-6">
            <div className="mx-auto max-w-[760px]">
              {!own ? (
                <div className="rounded-xl border border-border bg-surface px-4 py-3 text-center text-[13px] text-fg-muted" data-testid="shared-task-note">
                  {proj
                    ? t("Shared by {owner} in {project}. You can read it and its files; only they can continue it.", { owner: detail.data?.ownerName ?? t("a colleague"), project: proj.name })
                    : t("Shared by {owner}. You can read it and its files; only they can continue it.", { owner: detail.data?.ownerName ?? t("a colleague") })}
                </div>
              ) : (
                <WorkComposer
                  ref={composerRef}
                  value={input}
                  onChange={setInput}
                  onSubmit={() => send.mutate(input.trim())}
                  placeholder={active ? t("Add to the task while it works…") : t("Ask for changes or a next step…")}
                  busy={active}
                  onStop={() => stop.mutate()}
                  sending={send.isPending}
                  onFiles={code ? undefined : (list) => void upload(list)}
                />
              )}
              <div className="mt-2 flex flex-wrap justify-center gap-x-3 text-[11.5px] text-fg-subtle" data-testid="task-footer">
                <span>{code ? t("Works in your Code workspace {workspace}.", { workspace: code.name }) : t("Runs in a private folder on your organization's servers.")}</span>
                {task && task.inputTokens + task.outputTokens > 0 && <span className="tabular-nums">{t("{count} tokens", { count: formatTokens(task.inputTokens + task.outputTokens) })}</span>}
                {active && context && context.window > 0 && (
                  <span
                    className="tabular-nums"
                    title={t("How much of the model's context window the last step used. Older steps are summarized before it fills up.")}
                    data-testid="task-context"
                  >
                    {t("Context {percent}% · {used} of {window}", {
                      percent: Math.min(100, Math.round((context.used / context.window) * 100)),
                      used: formatTokens(context.used),
                      window: formatTokens(context.window),
                    })}
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Side panel */}
        <AnimatePresence initial={false}>
          {viewing && (
            <motion.aside
              key="viewer"
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 12 }}
              transition={{ duration: 0.18 }}
              className={cn(
                "absolute inset-y-0 right-0 z-30 flex flex-col border-l border-border bg-bg shadow-soft",
                viewerWide ? "w-full" : "w-full lg:w-[min(62%,1100px)] xl:relative xl:shadow-none",
              )}
            >
              <FileViewer
                taskId={taskId}
                files={files.data?.files}
                open={openFiles}
                active={activeFile}
                onActivate={openFile}
                onClose={closeFile}
                onCloseAll={() => {
                  setOpenFiles([]);
                  setActiveFile(null);
                  setViewerWide(false);
                }}
                expanded={viewerWide}
                onToggleExpand={() => setViewerWide((w) => !w)}
                onSave={proj?.canEdit ? (f) => saveFile.mutate(f.path) : undefined}
              />
            </motion.aside>
          )}
          {panel && !viewing && (
            <motion.aside
              initial={{ opacity: 0, x: 12 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 12 }}
              transition={{ duration: 0.18 }}
              className="absolute inset-y-0 right-0 z-20 flex w-[min(380px,100%)] flex-col border-l border-border bg-bg shadow-soft xl:relative xl:shadow-none"
            >
              <div className="flex h-10 shrink-0 items-end gap-5 border-b border-border px-4">
                {(["progress", "files"] as const).map((p) => (
                  <button
                    key={p}
                    onClick={() => setPanel(p)}
                    className={cn("-mb-px border-b-2 pb-2 text-[12.5px] capitalize transition-colors", panel === p ? "border-fg text-fg" : "border-transparent text-fg-subtle hover:text-fg-muted")}
                  >
                    {p === "files" ? `${t("Files")}${fileCount ? ` · ${fileCount}` : ""}` : t("Progress")}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto p-4">
                {panel === "progress" ? (
                  <ProgressPanel plan={plan} checklist={checklist} task={task} status={status} steps={items.reduce((n, i) => n + (i.kind === "steps" ? i.steps.length : 0), 0)} />
                ) : (
                  <FilesPanel
                    taskId={taskId}
                    files={files.data?.files}
                    truncated={files.data?.truncated}
                    onPreview={(f) => openFile(f.path)}
                    onUpload={own && !code && !workFolder ? () => uploadRef.current?.click() : undefined}
                    onSave={proj?.canEdit ? (f) => saveFile.mutate(f.path) : undefined}
                    projectName={proj?.name}
                    code={code}
                    workFolder={workFolder}
                    changes={workFolder && own ? <FolderChanges taskId={taskId} status={status} /> : task?.engine === "computer" ? <LiveScreen taskId={taskId} status={status} /> : null}
                  />
                )}
              </div>
            </motion.aside>
          )}
        </AnimatePresence>
      </div>

      <Dialog
        open={renaming}
        onOpenChange={setRenaming}
        title={t("Rename task")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(false)}>{t("Cancel")}</Button>
            <Button
              variant="primary"
              disabled={!newTitle.trim()}
              onClick={() => {
                update.mutate({ title: newTitle.trim() });
                setRenaming(false);
              }}
            >
              {t("Save")}
            </Button>
          </>
        }
      >
        <Input autoFocus value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
      </Dialog>
      <Dialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("Delete this task?")}
        description={code ? t("Its timeline is deleted. The files in the Code workspace {workspace} stay. This can't be undone.", { workspace: code.name }) : t("Its timeline and every file in its folder are deleted. This can't be undone.")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>{t("Cancel")}</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>{t("Delete task")}</Button>
          </>
        }
      />
    </div>
  );
}

/* ───────────── Timeline items ───────────── */

function TimelineItem({
  item,
  taskId,
  active,
  onDecide,
  deciding,
  onSaveAnswer,
}: {
  item: Item;
  taskId: string;
  active: boolean;
  onDecide: OnDecide;
  deciding?: string;
  onSaveAnswer?: (text: string) => void;
}) {
  const t = useT();
  switch (item.kind) {
    case "user":
      return (
        <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="mb-5 rounded-xl border border-border bg-surface-2 px-4 py-3 text-[14px] leading-relaxed whitespace-pre-wrap text-fg" data-testid="task-user">
          {item.text}
        </motion.div>
      );
    case "assistant":
      return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mb-5" data-testid="task-answer">
          <div className="mb-1.5 flex items-center gap-2 text-[12.5px] text-fg-subtle">
            <AppLogo className="size-4" />
          </div>
          <div className="pl-6">
            <Markdown content={item.text} lineBreaks fileUrl={(path) => `/api/work/tasks/${taskId}/files/content?path=${encodeURIComponent(path)}`} />
            {onSaveAnswer && (
              <Button variant="ghost" size="sm" className="mt-1 -ml-2 text-fg-subtle" onClick={() => onSaveAnswer(item.text)} data-testid="save-answer">
                <BookmarkPlus className="size-3.5" /> {t("Save to project")}
              </Button>
            )}
          </div>
        </motion.div>
      );
    case "steps":
      return (
        <div className="mb-5 space-y-0.5 pl-1" data-testid="task-steps">
          {item.steps.map((s) => (
            <StepRow key={s.callId} step={s} active={active} onDecide={onDecide} deciding={deciding} />
          ))}
        </div>
      );
    case "approval":
      return item.approval.toolName === "question" ? (
        <QuestionCard approval={item.approval} onDecide={onDecide} deciding={deciding} />
      ) : item.approval.status === "pending" ? (
        <ApprovalCard approval={item.approval} onDecide={onDecide} deciding={deciding} />
      ) : (
        <ApprovalNote approval={item.approval} />
      );
    case "error":
      return (
        <div className="mb-5 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2.5 text-[13px] text-danger" data-testid="task-error">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{item.text}</span>
        </div>
      );
    case "stopped":
      return (
        <div className="mb-5 flex items-center gap-2 text-[12.5px] text-fg-subtle">
          <XCircle className="size-3.5" /> {t("Stopped. Send a message to continue.")}
        </div>
      );
    case "compacted":
      return <CompactedNote item={item} />;
    case "stage":
      return (
        <div className="mb-5 flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-[12.5px] text-fg-subtle" data-testid="task-stage">
          <Layers className="size-3.5 shrink-0" />
          {item.state === "started"
            ? t("Stage {n} of {total} started in a fresh session: {name}.", { n: item.n, total: item.total, name: item.name })
            : item.state === "checks"
              ? t("Stage {n} of {total}: the checks found problems ({items}); the agent was sent back to fix them.", { n: item.n, total: item.total, items: item.failed.join(", ") })
              : t("Stage {n} of {total} done: {name}.", { n: item.n, total: item.total, name: item.name })}
        </div>
      );
    case "review":
      return <ReviewNote item={item} />;
    case "verification":
      return <VerificationBanner v={item.v} />;
    case "restarted":
      return (
        <div className="mb-5 flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-[12.5px] text-fg-subtle" data-testid="task-restarted">
          <Layers className="size-3.5 shrink-0" />
          {t("The model's memory was full, so the agent started over from the work so far: the request, its plan and the files in the folder.")}
        </div>
      );
  }
}

/** Older steps condensed to make room: the summary the agent goes on from, folded away until opened. */
function CompactedNote({ item }: { item: Extract<Item, { kind: "compacted" }> }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <div className="mb-5 rounded-lg border border-dashed border-border px-3 py-2 text-[12.5px] text-fg-subtle" data-testid="task-compacted">
      <button type="button" className="group flex w-full items-center gap-2 text-left" onClick={() => setOpen((o) => !o)} aria-expanded={open} disabled={!item.summary}>
        <Layers className="size-3.5 shrink-0" />
        <span>
          {t("Older steps were summarized to make room in the model's memory. Files and the plan are kept.")}
          {item.steps > 0 && <> {t("({steps} steps, about {tokens} tokens)", { steps: item.steps, tokens: formatTokens(item.tokens) })}</>}
        </span>
        {item.summary && <ChevronRight className={cn("ml-auto size-3.5 shrink-0 transition-transform", open && "rotate-90")} />}
      </button>
      {open && item.summary && (
        <div className="mt-2 border-t border-border pt-2 text-fg" data-testid="task-compacted-summary">
          <p className="mb-1.5 text-fg-subtle">{t("What the agent goes on from:")}</p>
          <Markdown content={item.summary} lineBreaks />
          {item.notes && <p className="mt-2 text-fg-subtle">{t("Its notes file was given back to it.")}</p>}
          {!!item.reinjected?.length && (
            <p className="mt-2 text-fg-subtle">{t("Files given back to it as they are now: {files}", { files: item.reinjected.join(", ") })}</p>
          )}
        </div>
      )}
    </div>
  );
}

/** The independent review: automatic checks that sent the agent back, the reviewer starting, what it found. */
function ReviewNote({ item }: { item: Extract<Item, { kind: "review" }> }) {
  const t = useT();
  const text =
    item.state === "started"
      ? t("Checking its work (round {round}) with {model}…", { round: item.round, model: item.model ?? "" })
      : item.state === "checks"
        ? t("Automatic checks found problems ({items}); the agent was sent back to fix them.", { items: item.failed.join(", ") })
        : t("Review round {round}: {passed} met, {failed} not right, {untested} not tested.", { round: item.round, passed: item.passed, failed: item.failed.length, untested: item.untested.length });
  return (
    <div className="mb-5 flex items-center gap-2 rounded-lg border border-dashed border-border px-3 py-2 text-[12.5px] text-fg-subtle" data-testid="task-review">
      <ClipboardCheck className="size-3.5 shrink-0" />
      <span>{text}</span>
      {item.state === "started" && item.reviewTaskId && (
        <a className="ml-auto shrink-0 underline underline-offset-2" href={`/app/work/${item.reviewTaskId}`} target="_blank" rel="noreferrer">
          {t("Open the review")}
        </a>
      )}
    </div>
  );
}

/** What the review found, at the end of a build: all met, or what was not. */
function VerificationBanner({ v }: { v: WorkVerification }) {
  const t = useT();
  const good = !v.skipped && v.passed === v.total;
  const unmet = v.items.filter((i) => i.status !== "pass");
  return (
    <div className={cn("mb-5 rounded-lg border px-3 py-2.5 text-[13px]", good ? "border-success/30 bg-success-soft text-fg" : "border-warning/40 bg-warning-soft text-fg")} data-testid="task-verification">
      <div className="flex items-center gap-2 font-medium">
        {good ? <CircleCheck className="size-4 shrink-0 text-success" /> : <TriangleAlert className="size-4 shrink-0 text-warning" />}
        {v.skipped
          ? t("It wasn't reviewed: {reason}.", { reason: v.skipped })
          : good
            ? t("All {total} requirements were checked and met.", { total: v.total })
            : t("Finished with issues: {passed} of {total} requirements met.", { passed: v.passed, total: v.total })}
      </div>
      {!good && unmet.length > 0 && (
        <ul className="mt-2 space-y-1 text-[12.5px] text-fg-muted">
          {unmet.slice(0, 8).map((i) => (
            <li key={i.id}>
              <span className="font-medium text-fg">{i.id}</span> {i.requirement}
              {i.observed && <span className="block text-fg-subtle">{i.observed}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function StepRow({ step, active, onDecide, deciding }: { step: Step; active: boolean; onDecide: OnDecide; deciding?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(step.name);
  const { verb, params, target } = describeCall(step.name, step.args);
  const pending = !step.result && active && step.approval?.status !== "pending";
  const failed = step.result?.isError;
  // Refused before it ran (arguments it couldn't take): it didn't "run" and fail.
  const notRun = step.result?.notRun;
  const exitCode = step.result?.exitCode;
  return (
    <div data-testid="task-step" data-tool={step.name} data-state={notRun ? "not-run" : failed ? "failed" : step.result ? "done" : "pending"}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="group flex w-full min-w-0 items-center gap-2.5 rounded-md py-1 pr-1 text-left text-[13px] text-fg-muted transition-colors hover:text-fg"
      >
        {pending ? <Loader2 className="size-3.5 shrink-0 animate-spin text-fg-subtle" /> : <Icon className={cn("size-3.5 shrink-0", notRun ? "text-warning" : failed ? "text-danger" : "text-fg-subtle")} />}
        {notRun ? (
          <span className="min-w-0 truncate" title={notRun} data-testid="step-not-run">
            {t("Not run: {reason}", { reason: notRun })}
          </span>
        ) : (
          <>
            <span className="shrink-0">{t(verb, params)}</span>
            {target && <span className="min-w-0 truncate font-mono text-[12px] text-fg-subtle">{target}</span>}
          </>
        )}
        {failed && !notRun && step.approval?.status !== "rejected" && (
          <span className="shrink-0 text-[11.5px] text-danger" data-testid="step-failed">
            {exitCode !== undefined ? t("failed, exit code {code}", { code: String(exitCode) }) : t("failed")}
          </span>
        )}
        <ChevronRight className={cn("ml-auto size-3.5 shrink-0 text-fg-subtle opacity-0 transition-all group-hover:opacity-100", open && "rotate-90 opacity-100")} />
      </button>
      {step.approval && (step.approval.status === "pending" ? <ApprovalCard approval={step.approval} onDecide={onDecide} deciding={deciding} /> : <ApprovalNote approval={step.approval} />)}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} className="overflow-hidden">
            <div className="my-1.5 ml-6 overflow-hidden rounded-lg border border-border bg-surface">
              <Pre label={step.name === "bash" ? t("Command") : t("Input")}>{step.name === "bash" ? String(step.args?.command ?? "") : JSON.stringify(step.args, null, 2)}</Pre>
              {step.result && (
                <Pre label={notRun ? t("Not run") : exitCode !== undefined ? t("Output (exit code {code})", { code: String(exitCode) }) : step.result.isError ? t("Error") : t("Output")} danger={step.result.isError}>
                  {step.result.text || t("(no output)")}
                </Pre>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function Pre({ label, children, danger }: { label: string; children: ReactNode; danger?: boolean }) {
  return (
    <div className="border-b border-border last:border-b-0">
      <div className="px-3 pt-2 text-[11px] text-fg-subtle">{label}</div>
      <pre className={cn("max-h-72 overflow-auto px-3 pt-1 pb-2.5 font-mono text-[12px] leading-relaxed whitespace-pre-wrap break-words", danger ? "text-danger" : "text-fg-muted")}>{children}</pre>
    </div>
  );
}

function ApprovalCard({ approval: a, onDecide, deciding }: { approval: Approval; onDecide: OnDecide; deciding?: string }) {
  const t = useT();
  const readOnlyOwner = useContext(ReadOnly);
  const { verb, params, target } = describeCall(a.toolName, a.detail);
  const command = a.toolName === "bash" ? String(a.detail?.command ?? "") : null;
  return (
    <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} className="my-2 ml-6 rounded-xl border border-warning/40 bg-surface p-4" data-testid="approval-card">
      <div className="flex items-center gap-2 text-[13px] text-fg">
        <ShieldAlert className="size-4 text-warning" /> {readOnlyOwner ? t("Waiting for {owner}'s approval", { owner: readOnlyOwner }) : t("Waiting for your approval")}
      </div>
      <p className="mt-1.5 text-[13px] text-fg-muted">
        {a.reason ?? t("This action needs a person to allow it.")}
        {!command && (
          <>
            {" · "}
            {t(verb, params)}
            {target && <span className="font-mono text-[12px]"> {target}</span>}
          </>
        )}
      </p>
      {command ? (
        <pre className="mt-2.5 max-h-48 overflow-auto rounded-lg border border-border bg-bg px-3 py-2 font-mono text-[12px] whitespace-pre-wrap text-fg">{command}</pre>
      ) : a.detail && Object.keys(a.detail).length > 0 ? (
        <pre className="mt-2.5 max-h-48 overflow-auto rounded-lg border border-border bg-bg px-3 py-2 font-mono text-[12px] whitespace-pre-wrap text-fg-muted">{JSON.stringify(a.detail, null, 2)}</pre>
      ) : null}
      {!readOnlyOwner && (
        <div className="mt-3 flex gap-2">
          <Button variant="primary" size="sm" loading={deciding === a.id} onClick={() => onDecide(a.id, "approve")} data-testid="approve">
            {t("Approve")}
          </Button>
          <Button variant="outline" size="sm" disabled={deciding === a.id} onClick={() => onDecide(a.id, "reject")} data-testid="reject">
            {t("Reject")}
          </Button>
        </div>
      )}
    </motion.div>
  );
}

interface AgentQuestion {
  question: string;
  header?: string;
  multiple?: boolean;
  options?: { label: string; description?: string }[];
}

/**
 * The agent's question (Agent AI's question tool): its options to pick, or the person's own words. The answer goes
 * straight back to the agent; "Let the agent decide" has it choose for itself and say what it chose.
 */
function QuestionCard({ approval: a, onDecide, deciding }: { approval: Approval; onDecide: OnDecide; deciding?: string }) {
  const t = useT();
  const readOnlyOwner = useContext(ReadOnly);
  const questions = (Array.isArray(a.detail?.questions) ? a.detail!.questions : []) as AgentQuestion[];
  const [picked, setPicked] = useState<string[][]>(() => questions.map(() => []));
  const [own, setOwn] = useState<string[]>(() => questions.map(() => ""));
  const answers = questions.map((_, i) => [...(picked[i] ?? []), ...(own[i]?.trim() ? [own[i]!.trim()] : [])]);
  const ready = questions.length > 0 && answers.every((x) => x.length > 0);
  const given = Array.isArray(a.detail?.answers) ? (a.detail!.answers as string[][]) : null;
  const pending = a.status === "pending";
  const pick = (i: number, label: string, multiple?: boolean) =>
    setPicked((p) => p.map((x, j) => (j !== i ? x : multiple ? (x.includes(label) ? x.filter((l) => l !== label) : [...x, label]) : x[0] === label ? [] : [label])));
  return (
    <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} className={cn("my-2 ml-6 rounded-xl border bg-surface p-4", pending ? "border-accent/50" : "border-border")} data-testid="question-card">
      <div className="flex items-center gap-2 text-[13px] text-fg">
        <MessageCircleQuestion className="size-4 text-accent" />
        {pending ? (readOnlyOwner ? t("Waiting for {owner}'s answer", { owner: readOnlyOwner }) : t("The agent has a question")) : t("The agent asked")}
      </div>
      <div className="mt-2 space-y-4">
        {questions.map((q, i) => (
          <div key={i}>
            <p className="text-[14px] text-fg">{q.question}</p>
            {pending && !readOnlyOwner ? (
              <>
                {(q.options?.length ?? 0) > 0 && (
                  <div className="mt-2 grid gap-1.5" role={q.multiple ? "group" : "radiogroup"}>
                    {q.options!.map((o) => {
                      const on = picked[i]?.includes(o.label);
                      return (
                        <button
                          key={o.label}
                          type="button"
                          role={q.multiple ? "checkbox" : "radio"}
                          aria-checked={on}
                          onClick={() => pick(i, o.label, q.multiple)}
                          className={cn("rounded-lg border px-3 py-2 text-left transition-colors", on ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2")}
                          data-testid="question-option"
                        >
                          <span className="flex items-center gap-2 text-[13px] text-fg">
                            {on ? <CircleCheck className="size-3.5 shrink-0 text-accent" /> : <Circle className="size-3.5 shrink-0 text-fg-subtle" />}
                            {o.label}
                          </span>
                          {o.description && <span className="mt-0.5 block pl-5.5 text-[12px] text-fg-muted">{o.description}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                <Input
                  className="mt-2"
                  value={own[i] ?? ""}
                  onChange={(e) => setOwn((p) => p.map((x, j) => (j === i ? e.target.value : x)))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && ready) onDecide(a.id, "approve", answers);
                  }}
                  placeholder={(q.options?.length ?? 0) > 0 ? t("Or write your own answer") : t("Your answer")}
                  maxLength={2000}
                  data-testid="question-own"
                />
              </>
            ) : (
              <p className="mt-1 text-[13px] text-fg-muted" data-testid="question-answer">
                {given?.[i]?.length ? given[i]!.join(", ") : a.status === "pending" ? "" : t("Not answered: the agent chose for itself.")}
              </p>
            )}
          </div>
        ))}
      </div>
      {pending && !readOnlyOwner && (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="primary" size="sm" disabled={!ready} loading={deciding === a.id} onClick={() => onDecide(a.id, "approve", answers)} data-testid="question-send">
            {t("Send answer")}
          </Button>
          <Button variant="outline" size="sm" disabled={deciding === a.id} onClick={() => onDecide(a.id, "reject")} data-testid="question-skip">
            {t("Let the agent decide")}
          </Button>
        </div>
      )}
    </motion.div>
  );
}

function ApprovalNote({ approval: a }: { approval: Approval }) {
  const text = a.status === "approved" ? "Approved" : a.status === "rejected" ? "Rejected. The agent was told not to do this." : "Approval expired";
  return (
    <div className={cn("ml-6 flex items-center gap-1.5 py-0.5 text-[12px]", a.status === "approved" ? "text-fg-subtle" : "text-warning")} data-testid="approval-note">
      <ShieldAlert className="size-3" /> {text}
    </div>
  );
}

function Working({ status, draft, thinking }: { status: TaskStatus; draft: string; thinking: string }) {
  if (status === "needs_approval") return null;
  const label = status === "queued" ? "Waiting for a free slot…" : draft ? "Writing…" : thinking ? "Thinking…" : "Working…";
  return (
    <div className="mb-5">
      <div className="mb-1.5 flex items-center gap-2 text-[12.5px]">
        <AppLogo className="size-4" />
        <span className="bg-[linear-gradient(90deg,var(--fg-subtle)_0%,var(--fg)_50%,var(--fg-subtle)_100%)] bg-[length:200%_100%] bg-clip-text text-transparent animate-shimmer">
          {label}
        </span>
      </div>
      {thinking && !draft && (
        <p className="line-clamp-3 pl-6 text-[12.5px] leading-relaxed text-fg-subtle italic" data-testid="thinking">
          {thinking.slice(-400)}
        </p>
      )}
      {draft && (
        <div className="pl-6">
          <Markdown content={draft} lineBreaks />
        </div>
      )}
    </div>
  );
}

/* ───────────── Side panel ───────────── */

function ProgressPanel({ plan, checklist, task, status, steps }: { plan: { content: string; status: string }[]; checklist: ChecklistItem[]; task?: WorkTaskDetail["task"]; status: TaskStatus; steps: number }) {
  const t = useT();
  const done = plan.filter((p) => p.status === "completed").length;
  const met = checklist.filter((c) => c.status === "pass").length;
  return (
    <div className="space-y-6 text-[13px]">
      {checklist.length > 0 && (
        <div data-testid="checklist">
          <div className="flex items-center justify-between text-[12px] text-fg-subtle">
            <span className="flex items-center gap-1.5">
              <ClipboardCheck className="size-3.5" /> {t("Checklist")}
            </span>
            <span className="tabular-nums">{t("{passed} of {total} met", { passed: met, total: checklist.length })}</span>
          </div>
          <ol className="mt-2 space-y-2">
            {checklist.map((c) => (
              <li key={c.id} className="flex items-start gap-2" title={c.observed}>
                {c.status === "pass" ? <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" /> : c.status === "fail" ? <XCircle className="mt-0.5 size-3.5 shrink-0 text-danger" /> : <Circle className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />}
                <span className={c.status === "pass" ? "text-fg-muted" : "text-fg"}>
                  {c.requirement}
                  {c.status === "fail" && c.observed && <span className="mt-0.5 block text-[12px] text-danger">{c.observed}</span>}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
      <div>
        <div className="flex items-center justify-between text-[12px] text-fg-subtle">
          <span>{t("Plan")}</span>
          {plan.length > 0 && <span className="tabular-nums">{t("{done} of {total}", { done, total: plan.length })}</span>}
        </div>
        {plan.length === 0 ? (
          <p className="mt-2 text-[12.5px] leading-relaxed text-fg-subtle">{t("For longer tasks the agent writes a plan here and checks items off as it goes.")}</p>
        ) : (
          <ol className="mt-2 space-y-2" data-testid="plan">
            {plan.map((p, i) => (
              <li key={i} className="flex items-start gap-2">
                {p.status === "completed" ? (
                  <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-success" />
                ) : p.status === "in_progress" ? (
                  <Loader2 className={cn("mt-0.5 size-3.5 shrink-0 text-fg-subtle", ACTIVE.includes(status) && "animate-spin")} />
                ) : (
                  <Circle className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" />
                )}
                <span className={p.status === "completed" ? "text-fg-muted" : "text-fg"}>{p.content}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
      {task && (
        <div>
          <div className="text-[12px] text-fg-subtle">{t("Details")}</div>
          <dl className="mt-2 divide-y divide-border rounded-lg border border-border">
            {[
              [t("Status"), <StatusPill key="s" status={status} />],
              [t("Steps"), steps],
              [t("Tokens"), formatTokens(task.inputTokens + task.outputTokens)],
              [t("Started"), timeAgo(task.createdAt, t)],
              ...(task.finishedAt && !ACTIVE.includes(status) ? [[t("Finished"), timeAgo(task.finishedAt, t)]] : []),
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between gap-3 px-3 py-2">
                <dt className="text-fg-subtle">{k}</dt>
                <dd className="text-fg tabular-nums">{v as ReactNode}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </div>
  );
}

function FilesPanel({
  taskId,
  files,
  truncated,
  onPreview,
  onUpload,
  onSave,
  projectName,
  code,
  workFolder,
  changes,
}: {
  taskId: string;
  files?: WorkFile[];
  truncated?: boolean;
  onPreview: (f: WorkFile) => void;
  onUpload?: () => void;
  onSave?: (f: WorkFile) => void;
  projectName?: string;
  /** A Code task's workspace: listed read only (people change it in the editor). */
  code?: { id: string; name: string } | null;
  /** The folder the task works in directly. */
  workFolder?: string | null;
  /** What the task changed in its folder, with undo. */
  changes?: ReactNode;
}) {
  const t = useT();
  if (!files) return <Skeleton className="h-24 rounded-lg" />;
  return (
    <div>
      <div className="flex h-8 items-center justify-between gap-2">
        {code ? (
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-subtle" data-testid="files-code-workspace">
            <Code2 className="size-3.5 shrink-0" />
            <span className="truncate">{t("Code workspace · {workspace}", { workspace: code.name })}</span>
          </span>
        ) : workFolder ? (
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-fg-subtle" title={workFolder} data-testid="files-work-folder">
            <FolderOpen className="size-3.5 shrink-0" />
            <span className="truncate">{t("Working in {folder}", { folder: workFolder })}</span>
          </span>
        ) : (
          <span className="text-[12px] text-fg-subtle">{t("Task folder")}</span>
        )}
        {code && (
          <Button variant="ghost" size="sm" asChild>
            <Link href={`/app/code/${code.id}`}>{t("Open in Code")}</Link>
          </Button>
        )}
        {onUpload && (
          <Button variant="ghost" size="sm" onClick={onUpload}>
            <Upload className="size-3.5" /> {t("Add")}
          </Button>
        )}
      </div>
      {files.length === 0 ? (
        <p className="mt-2 text-[12.5px] leading-relaxed text-fg-subtle">
          {code ? t("Files in this Code workspace appear here. Change them in the editor.") : t("Files the agent creates appear here. You can also add files for it to work on.")}
        </p>
      ) : (
        <ul className="mt-1 space-y-px" data-testid="files">
          {files.map((f) => (
            <li key={f.path} className="group flex items-center gap-2 rounded-md px-1.5 py-1.5 hover:bg-surface-2">
              <FileIcon name={f.path} className="size-3.5 shrink-0" />
              <button type="button" onClick={() => onPreview(f)} className="min-w-0 flex-1 truncate text-left text-[13px] text-fg" title={f.path}>
                {f.path}
              </button>
              <span className="shrink-0 text-[11.5px] text-fg-subtle tabular-nums">{formatBytes(f.size)}</span>
              {onSave && !f.path.startsWith("project/") && (
                <Tooltip content={projectName ? t("Save to {project}", { project: projectName }) : t("Save to the project")}>
                  <button
                    type="button"
                    onClick={() => onSave(f)}
                    aria-label={t("Save {path} to the project", { path: f.path })}
                    className="rounded p-0.5 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus:opacity-100"
                    data-testid="save-file"
                  >
                    <BookmarkPlus className="size-3.5" />
                  </button>
                </Tooltip>
              )}
              <a
                href={`/api/work/tasks/${taskId}/files/content?path=${encodeURIComponent(f.path)}&download=1`}
                aria-label={t("Download {path}", { path: f.path })}
                className="rounded p-0.5 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus:opacity-100"
              >
                <Download className="size-3.5" />
              </a>
            </li>
          ))}
        </ul>
      )}
      {truncated && <p className="mt-2 text-[12px] text-fg-subtle">{t("Showing the first 1,000 files.")}</p>}
      {changes}
    </div>
  );
}

/** Computer AI: the latest screenshot, refreshed while the task works. */
function LiveScreen({ taskId, status }: { taskId: string; status: string }) {
  const t = useT();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!ACTIVE.includes(status as TaskStatus)) return;
    const timer = setInterval(() => setTick((n) => n + 1), 2000);
    return () => clearInterval(timer);
  }, [status]);
  return (
    <div className="mt-4 border-t border-border pt-3" data-testid="live-screen">
      <div className="mb-1.5 text-[12px] font-medium text-fg">{t("Screen")}</div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`/api/work/tasks/${taskId}/files/content?path=screen.jpg&t=${tick}`}
        alt={t("The computer's screen")}
        className="w-full rounded-md border border-border"
        onError={(e) => ((e.target as HTMLImageElement).style.visibility = "hidden")}
        onLoad={(e) => ((e.target as HTMLImageElement).style.visibility = "visible")}
      />
      <p className="mt-1.5 text-[11.5px] text-fg-subtle">{t("To stop it at once, move the mouse to the top-left corner of the screen.")}</p>
    </div>
  );
}

