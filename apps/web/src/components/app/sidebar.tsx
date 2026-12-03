"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  BookOpenCheck,
  Calculator,
  Check,
  Library,
  FolderInput,
  FolderOpen,
  Plus,
  ChevronDown,
  ChevronsUpDown,
  Code2,
  FileText,
  Folder,
  LogOut,
  MessageSquare,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  Shield,
  SquarePen,
  Trash2,
  Workflow,
  Sparkles,
  Bot,
  Monitor,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { Avatar, Kbd, Tooltip } from "@/components/ui/misc";
import { Dialog, Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger } from "@/components/ui/overlay";
import { del, get, patch } from "@/lib/api";
import { cn } from "@/lib/cn";
import type { ChatSummary } from "@/lib/types";
import { MoveToProjectDialog, NewProjectDialog } from "@/components/projects/projects";
import { NotificationsButton } from "./notifications";
import { SearchPalette } from "./search-palette";
import { useCanUseModule, useSession } from "./session";
import { StatusIcon } from "@/components/work/parts";
import { SUPER_AI_HIDDEN, usePendingApprovals, useWorkInfo, useWorkTasks } from "@/lib/work";
import { useCodeWorkspaces } from "@/lib/code";
import { chatTitle } from "@/lib/format";
import { WorkspaceIcon, workspaceIconTone } from "@/lib/workspace-icons";
import { useT } from "@/i18n";

export function useChats(workspaceId: string) {
  return useQuery({
    queryKey: ["chats", workspaceId],
    queryFn: () => get<ChatSummary[]>(`/api/chats?workspaceId=${workspaceId}`),
    enabled: !!workspaceId,
  });
}

/** Rounded tile for a workspace. A chosen icon uses its color; otherwise the initial. */
export function WorkspaceTile({ name, icon, className }: { name: string; icon?: string | null; className?: string }) {
  const hues = [190, 260, 330, 20, 140, 45, 210, 290];
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = hues[h % hues.length]!;
  const b = hues[(h >> 3) % hues.length]!;
  const tone = icon ? workspaceIconTone(icon) : null;
  return (
    <span
      className={cn("flex size-5 shrink-0 items-center justify-center rounded-md text-[10px] font-semibold text-white", className)}
      style={tone ? { background: tone.soft } : { background: `linear-gradient(135deg, oklch(0.72 0.15 ${a}), oklch(0.6 0.17 ${b}))` }}
      aria-hidden
    >
      {icon ? <WorkspaceIcon icon={icon} className="size-3" /> : name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function NavItem({
  href,
  icon,
  children,
  active,
  soon,
  shortcut,
  action,
  hint,
}: {
  href: string;
  icon: ReactNode;
  children: ReactNode;
  active?: boolean;
  soon?: boolean;
  shortcut?: ReactNode;
  /** Sits on the row, outside the link, so a click does not navigate. */
  action?: ReactNode;
  /** What the section is for, shown on hover. */
  hint?: string;
}) {
  const t = useT();
  const link = (
    <Link
      href={href}
      title={hint}
      className={cn(
        "group flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors",
        action && "pr-8",
        active ? "bg-surface-2 text-fg" : soon ? "text-fg-subtle hover:bg-surface-2/70" : "text-fg-muted hover:bg-surface-2/70 hover:text-fg",
      )}
    >
      <span className={cn("[&>svg]:size-4", active ? "text-fg" : "text-fg-subtle")}>{icon}</span>
      <span className="flex-1 truncate">{children}</span>
      {soon && <span className="text-[11px] text-fg-subtle">{t("Soon")}</span>}
      {shortcut}
    </Link>
  );
  if (!action) return link;
  return (
    <div className="relative">
      {link}
      <div className="absolute inset-y-0 right-1 flex items-center">{action}</div>
    </div>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return <div className="px-2 pb-1 pt-3 text-[11px] font-medium uppercase tracking-wide text-fg-subtle first:pt-0">{children}</div>;
}

function SectionLabel({ children, open, onToggle, action }: { children: ReactNode; open?: boolean; onToggle?: () => void; action?: ReactNode }) {
  return (
    <div className="group/label flex h-7 items-center">
      <button
        type="button"
        onClick={onToggle}
        className="flex h-7 flex-1 items-center gap-1 px-2 text-[12px] text-fg-subtle transition-colors hover:text-fg-muted"
      >
        {children}
        {onToggle && <ChevronDown className={cn("size-3 transition-transform", !open && "-rotate-90")} />}
      </button>
      {action}
    </div>
  );
}

export function Sidebar({ onCollapse }: { onCollapse: () => void }) {
  const t = useT();
  const { me, workspace, workspaceId, setWorkspaceId, signOut } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const chats = useChats(workspaceId);
  const [searchOpen, setSearchOpen] = useState(false);
  const [chatsOpen, setChatsOpen] = useState(true);
  const [newProject, setNewProject] = useState(false);
  const [moving, setMoving] = useState<ChatSummary | null>(null);
  const [renaming, setRenaming] = useState<ChatSummary | null>(null);
  const [newTitle, setNewTitle] = useState("");

  // ⌘K / Ctrl+K opens search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const all = chats.data ?? [];
  const pinned = all.filter((c) => c.pinned);
  const recent = all.filter((c) => !c.pinned);

  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; title?: string; pinned?: boolean; archived?: boolean }) => patch(`/api/chats/${id}`, body),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["chats", workspaceId] });
      if (v.archived !== undefined) qc.invalidateQueries({ queryKey: ["archived", workspaceId] });
      if (v.archived) {
        if (pathname === `/app/chat/${v.id}`) router.push("/app/chat");
        toast(t("Chat archived"), { action: { label: t("Undo"), onClick: () => update.mutate({ id: v.id, archived: false }) } });
      }
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => del(`/api/chats/${id}`),
    onSuccess: (_d, id) => {
      qc.invalidateQueries({ queryKey: ["chats", workspaceId] });
      if (pathname === `/app/chat/${id}`) router.push("/app/chat");
      toast(t("Chat deleted"));
    },
  });

  const sections = workspace?.sections ?? ["chat"];
  // A guest from another team: only the projects they were added to (chats and tasks happen inside them).
  const guest = workspace?.role === "guest" && !me.isAdmin;
  const inWork = pathname.startsWith("/app/work");
  const inCode = pathname.startsWith("/app/code");
  // A section shows when the license includes it and the person (or an admin) has it enabled.
  const can = (s: "chat" | "work" | "code") => (me.license?.sections.includes(s) ?? true) && (sections.includes(s) || me.isAdmin);
  const canLearn = useCanUseModule("learning");
  const canCalc = useCanUseModule("calculators");
  const canKnow = useCanUseModule("knowledge");
  // Work AI and Super AI are two separate things, each with its own page and task list (Super AI only when an admin has
  // turned it on); a task page shows the list of the engine the task belongs to.
  const workInfo = useWorkInfo(can("work") ? workspaceId : "");
  const hasSuper = !SUPER_AI_HIDDEN && !!workInfo.data?.superAi;
  const dshTasks = useWorkTasks(can("work") ? workspaceId : "");
  const superTasks = useWorkTasks(can("work") && hasSuper ? workspaceId : "", "claude");
  const inSuper = pathname.startsWith("/app/work/super") || (hasSuper && (superTasks.data ?? []).some((x) => pathname === `/app/work/${x.id}`));
  const hasAgent = !!workInfo.data?.agentAi;
  const agentTasks = useWorkTasks(can("work") && hasAgent ? workspaceId : "", "opencode");
  const inAgent = pathname.startsWith("/app/work/agent") || (hasAgent && (agentTasks.data ?? []).some((x) => pathname === `/app/work/${x.id}`));
  const hasComputer = !!workInfo.data?.computerAi;
  const computerTasks = useWorkTasks(can("work") && hasComputer ? workspaceId : "", "computer");
  const inComputer = pathname.startsWith("/app/work/computer") || (hasComputer && (computerTasks.data ?? []).some((x) => pathname === `/app/work/${x.id}`));
  const workTasks = inSuper ? superTasks : inAgent ? agentTasks : inComputer ? computerTasks : dshTasks;
  const codeWorkspaces = useCodeWorkspaces(inCode && can("code") ? workspaceId : "");
  const approvalsQ = usePendingApprovals(can("work") ? workspaceId : "");
  const pendingApprovals = approvalsQ.data?.length ?? 0;

  const chatRow = (c: ChatSummary) => {
    const active = pathname === `/app/chat/${c.id}`;
    return (
      <div
        key={c.id}
        className={cn(
          "group relative flex h-8 items-center rounded-md transition-colors",
          active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface-2/70 hover:text-fg",
        )}
      >
        <Link href={`/app/chat/${c.id}`} className="min-w-0 flex-1 truncate px-2 text-[13px]">
          {chatTitle(c.title, t)}
        </Link>
        <Menu>
          <MenuTrigger asChild>
            <button
              aria-label={t("Chat options")}
              className="mr-1 rounded p-0.5 text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 hover:text-fg focus:opacity-100 data-[state=open]:opacity-100"
            >
              <MoreHorizontal className="size-4" />
            </button>
          </MenuTrigger>
          <MenuContent align="start" side="right" className="min-w-40">
            <MenuItem icon={<Pencil />} onSelect={() => { setRenaming(c); setNewTitle(c.title); }}>{t("Rename")}</MenuItem>
            <MenuItem icon={c.pinned ? <PinOff /> : <Pin />} onSelect={() => update.mutate({ id: c.id, pinned: !c.pinned })}>
              {c.pinned ? t("Unpin") : t("Pin")}
            </MenuItem>
            <MenuItem icon={<FolderInput />} onSelect={() => setMoving(c)}>{t("Move to project")}</MenuItem>
            <MenuItem icon={<Archive />} onSelect={() => update.mutate({ id: c.id, archived: true })}>{t("Archive")}</MenuItem>
            <MenuSeparator />
            <MenuItem icon={<Trash2 />} danger onSelect={() => remove.mutate(c.id)}>{t("Delete")}</MenuItem>
          </MenuContent>
        </Menu>
      </div>
    );
  };

  return (
    <aside className="flex h-full w-full flex-col bg-bg-subtle">
      {/* Workspace switcher */}
      <div className="flex items-center gap-1 px-2 pt-2">
        <Menu>
          <MenuTrigger asChild>
            <button className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-surface px-2 text-left transition-colors hover:border-border-strong">
              <WorkspaceTile name={workspace?.name ?? me.org.name} icon={workspace?.icon} />
              <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{workspace?.name ?? t("No workspace")}</span>
              {workspace && <span className="shrink-0 text-[11px] text-fg-subtle">{workspace.role === "guest" ? t("guest") : t("team")}</span>}
              <ChevronsUpDown className="size-3.5 shrink-0 text-fg-subtle" />
            </button>
          </MenuTrigger>
          <MenuContent className="w-60">
            <MenuLabel>{me.org.name}</MenuLabel>
            {me.workspaces.map((w) => (
              <MenuItem
                key={w.id}
                onSelect={() => {
                  setWorkspaceId(w.id);
                  // A guest is there only for their projects.
                  router.push(w.role === "guest" ? "/app/projects" : "/app/chat");
                }}
                icon={<WorkspaceTile name={w.name} icon={w.icon} className="size-4 text-[9px]" />}
                shortcut={w.id === workspaceId ? <Check className="size-3.5" /> : w.role === "guest" ? <span className="text-[11px] text-fg-subtle">{t("guest")}</span> : null}
              >
                {w.name}
              </MenuItem>
            ))}
            {me.workspaces.length === 0 && <div className="px-2 py-1.5 text-xs text-fg-subtle">{t("You aren't in any workspace yet.")}</div>}
          </MenuContent>
        </Menu>
        <Tooltip content={<span className="flex items-center gap-1.5">{t("Hide sidebar")} <Kbd>⌘</Kbd><Kbd>B</Kbd></span>}>
          <Button variant="ghost" size="icon-sm" onClick={onCollapse} aria-label={t("Collapse sidebar")}>
            <PanelLeft className="size-4" />
          </Button>
        </Tooltip>
      </div>

      {/* Search */}
      <div className="px-2 pt-2">
        <button
          type="button"
          onClick={() => setSearchOpen(true)}
          className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-surface px-2 text-left transition-colors hover:border-border-strong"
          data-testid="open-search"
        >
          <Search className="size-3.5 shrink-0 text-fg-subtle" />
          <span className="min-w-0 flex-1 text-[13px] text-fg-subtle">{t("Search")}</span>
          <span className="flex gap-0.5">
            <Kbd>⌘</Kbd>
            <Kbd>K</Kbd>
          </span>
        </button>
      </div>

      {/* Primary nav: Ask, Do, Learn. Projects is listed once, with new-project on that row. */}
      <nav className="px-2 pt-3">
        <GroupLabel>{t("Ask")}</GroupLabel>
        <div className="space-y-px">
          {!guest && (
            <NavItem href="/app/chat" icon={<SquarePen />} active={pathname === "/app/chat"}>
              {t("New chat")}
            </NavItem>
          )}
          {can("chat") && !guest && (
            <NavItem href="/app/chat" icon={<MessageSquare />} active={pathname.startsWith("/app/chat/")} hint={t("Ask, discuss and decide, with your project's facts.")}>
              {t("Chat AI")}
            </NavItem>
          )}
          {can("chat") && (
            <NavItem
              href="/app/projects"
              icon={<FolderOpen />}
              active={pathname.startsWith("/app/projects")}
              action={
                <Tooltip content={t("New project")}>
                  <button
                    type="button"
                    aria-label={t("New project")}
                    onClick={() => setNewProject(true)}
                    className="rounded p-0.5 text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg"
                  >
                    <Plus className="size-3.5" />
                  </button>
                </Tooltip>
              }
            >
              {t("Projects")}
            </NavItem>
          )}
          {can("chat") && (
            <NavItem href="/app/documents" icon={<FileText />} active={pathname.startsWith("/app/documents")}>
              {t("Documents")}
            </NavItem>
          )}
        </div>
        {(can("work") || can("code")) && !guest && (
          <>
            <GroupLabel>{t("Do")}</GroupLabel>
            <div className="space-y-px">
              {can("work") && (
                <NavItem href="/app/work" icon={<Workflow />} active={pathname.startsWith("/app/work") && !inSuper && !inAgent && !inComputer} hint={t("Hand over a job; get finished files back.")} shortcut={pendingApprovals > 0 ? <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-warning px-1 text-[10px] font-medium text-bg" aria-label={t("{pendingApprovals} waiting for approval", { pendingApprovals: pendingApprovals })}>{pendingApprovals}</span> : undefined}>
                  {t("Work AI")}
                </NavItem>
              )}
              {can("work") && hasSuper && (
                <NavItem href="/app/work/super" icon={<Sparkles />} active={inSuper} hint={t("The Claude Code engine, to compare with Work AI.")}>
                  {t("Super AI")}
                </NavItem>
              )}
              {can("work") && hasAgent && (
                <NavItem href="/app/work/agent" icon={<Bot />} active={inAgent} hint={t("The opencode engine: fast and light, to compare with Work AI.")}>
                  {t("Agent AI")}
                </NavItem>
              )}
              {can("work") && hasComputer && (
                <NavItem href="/app/work/computer" icon={<Monitor />} active={inComputer} hint={t("Uses this computer's screen, mouse and keyboard.")}>
                  {t("Computer AI")}
                </NavItem>
              )}
              {can("code") && (
                <NavItem href="/app/code" icon={<Code2 />} active={pathname.startsWith("/app/code")}>
                  {t("Code")}
                </NavItem>
              )}
            </div>
          </>
        )}
        {(canLearn || canCalc || canKnow) && (
          <>
            <GroupLabel>{t("Learn")}</GroupLabel>
            <div className="space-y-px">
              {canLearn && (
                <NavItem href="/app/learning" icon={<BookOpenCheck />} active={pathname.startsWith("/app/learning")}>
                  {t("Learning")}
                </NavItem>
              )}
              {canCalc && (
                <NavItem href="/app/calculators" icon={<Calculator />} active={pathname.startsWith("/app/calculators")}>
                  {t("Calculators")}
                </NavItem>
              )}
              {canKnow && (
                <NavItem href="/app/knowledge" icon={<Library />} active={pathname.startsWith("/app/knowledge")}>
                  {t("Knowledge")}
                </NavItem>
              )}
            </div>
          </>
        )}
      </nav>

      {/* Chats */}
      <div className="mt-4 min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {inWork ? (
          <div className="mb-3">
            <SectionLabel>{t("Tasks")}</SectionLabel>
            <div className="space-y-px">
              {(workTasks.data ?? []).slice(0, 30).map((task) => {
                const active = pathname === `/app/work/${task.id}`;
                return (
                  <Link
                    key={task.id}
                    href={`/app/work/${task.id}`}
                    className={cn(
                      "flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors",
                      active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface-2/70 hover:text-fg",
                    )}
                  >
                    <StatusIcon status={task.status} className="size-3" />
                    <span className="min-w-0 flex-1 truncate">{task.title}</span>
                    {/* Started in Aatmiq Code: it works in that Code workspace. */}
                    {task.codeWorkspaceId && (
                      <span className="flex shrink-0 items-center gap-1 text-[11px] text-fg-subtle" title={task.codeWorkspaceName ?? undefined} data-testid="task-code-mark">
                        <Code2 className="size-3" />
                        {t("Code")}
                      </span>
                    )}
                  </Link>
                );
              })}
              {workTasks.data?.length === 0 && <p className="px-2 py-2 text-[12.5px] text-fg-subtle">{t("Your tasks will appear here.")}</p>}
            </div>
          </div>
        ) : inCode ? (
          <div className="mb-3">
            <SectionLabel>{t("Workspaces")}</SectionLabel>
            <div className="space-y-px">
              {(codeWorkspaces.data ?? []).map((w) => {
                const active = pathname === `/app/code/${w.id}`;
                return (
                  <Link
                    key={w.id}
                    href={`/app/code/${w.id}`}
                    className={cn(
                      "flex h-8 items-center gap-2 rounded-md px-2 text-[13px] transition-colors",
                      active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface-2/70 hover:text-fg",
                    )}
                  >
                    <Folder className="size-3.5 shrink-0 text-fg-subtle" />
                    <span className="min-w-0 flex-1 truncate">{w.name}</span>
                  </Link>
                );
              })}
              {codeWorkspaces.data?.length === 0 && <p className="px-2 py-2 text-[12.5px] text-fg-subtle">{t("Your workspaces will appear here.")}</p>}
            </div>
          </div>
        ) : null}
        {!inWork && !inCode && pinned.length > 0 && (
          <div className="mb-3">
            <SectionLabel>{t("Pinned")}</SectionLabel>
            <div className="space-y-px">{pinned.map(chatRow)}</div>
          </div>
        )}
        {!inWork && !inCode && (
        <SectionLabel open={chatsOpen} onToggle={() => setChatsOpen((o) => !o)}>
          {t("Chats")}
        </SectionLabel>
        )}
        {!inWork && !inCode && chatsOpen && (
          <div className="space-y-px">
            {chats.isLoading &&
              [70, 90, 60].map((w) => (
                <div key={w} className="mx-2 my-2.5 h-2.5 animate-pulse rounded bg-surface-2" style={{ width: `${w}%` }} />
              ))}
            {recent.map(chatRow)}
            {chats.data && all.length === 0 && (
              <p className="px-2 py-2 text-[12.5px] text-fg-subtle">{t("Your conversations will appear here.")}</p>
            )}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="space-y-px border-t border-border px-2 pt-2 pb-2">
        {(me.isAdmin || me.isWorkspaceAdmin) && (
          <NavItem href="/admin" icon={<Shield />}>
            {t("Admin console")}
          </NavItem>
        )}
        <div className="flex items-center gap-1">
          <Menu>
            <MenuTrigger asChild>
              <button className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-surface-2">
                <Avatar name={me.user.name} image={me.user.image} className="size-5 text-[9px]" />
                <span className="min-w-0 flex-1 truncate text-[13px] text-fg">{me.user.name}</span>
                <MoreHorizontal className="size-4 text-fg-subtle" />
              </button>
            </MenuTrigger>
            <MenuContent side="top" className="w-56">
              <MenuLabel>{me.user.email}</MenuLabel>
              <MenuItem icon={<Settings />} onSelect={() => router.push("/app/settings")}>{t("Settings")}</MenuItem>
              {(me.isAdmin || me.isWorkspaceAdmin) && (
                <MenuItem icon={<Shield />} onSelect={() => router.push("/admin")}>{t("Admin console")}</MenuItem>
              )}
              <MenuSeparator />
              <MenuItem icon={<LogOut />} onSelect={signOut}>{t("Sign out")}</MenuItem>
            </MenuContent>
          </Menu>
          <NotificationsButton />
        </div>
      </div>

      <SearchPalette open={searchOpen} onOpenChange={setSearchOpen} recents={all} />
      <NewProjectDialog open={newProject} onOpenChange={setNewProject} />
      <MoveToProjectDialog chat={moving} onOpenChange={(o) => !o && setMoving(null)} />
      <Dialog
        open={!!renaming}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={t("Rename chat")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setRenaming(null)}>{t("Cancel")}</Button>
            <Button
              variant="primary"
              onClick={() => {
                if (renaming && newTitle.trim()) update.mutate({ id: renaming.id, title: newTitle.trim() });
                setRenaming(null);
              }}
            >
              {t("Save")}
            </Button>
          </>
        }
      >
        <Input
          autoFocus
          value={newTitle}
          onChange={(e) => setNewTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && renaming && newTitle.trim()) {
              update.mutate({ id: renaming.id, title: newTitle.trim() });
              setRenaming(null);
            }
          }}
        />
      </Dialog>
    </aside>
  );
}
