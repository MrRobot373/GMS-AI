"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { ConnectorsSection } from "@/components/admin/connectors";
import { Section } from "@/components/admin/table";
import { PageHeader } from "@/components/app/page-header";
import { Button } from "@/components/ui/button";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Card, Switch } from "@/components/ui/misc";
import { Skeleton } from "@/components/ui/spinner";
import { StatTile } from "@/components/admin/charts";
import { get, post, put } from "@/lib/api";
import { cn } from "@/lib/cn";
import { COMPUTER_AI_HIDDEN, SUPER_AI_HIDDEN } from "@/lib/work";

import { msg, useT } from "@/i18n";
import { useProductName } from "@/components/app/session";
interface WorkSettings {
  approvals: "risky" | "always" | "never";
  searxngUrl: string | null;
  allowNetwork: boolean;
  maxConcurrentPerUser: number;
  maxRunning: number;
  idleMinutes: number;
  browser: boolean;
  superAi: boolean;
  agentAi: boolean;
  computerAi: boolean;
  browserAllowedHosts: string[];
  folderRoots: string[];
  taskRetentionDays: number | null;
  taskStorageMbPerUser: number | null;
  clearPackages: boolean;
  containerCpus: number;
  containerMemoryMb: number;
  containerNetwork: "proxy" | "none";
}
interface AdminWork {
  settings: WorkSettings;
  licensed: boolean;
  browserInstalled: boolean;
  /** The Claude Code engine (Super AI) is installed on this server. */
  superAiInstalled: boolean;
  /** Agent AI's engine is installed on this server. */
  agentAiInstalled: boolean;
  /** Computer AI can control this machine (null), or why not. */
  computerAiSupport: string | null;
  /** "container" when the server runs each task in its own Docker container. */
  isolation: "container" | "process";
  stats: { running: number; queued: number; week: number };
}

const APPROVALS: { value: WorkSettings["approvals"]; title: string; desc: string }[] = [
  { value: "risky", title: msg("Before risky actions"), desc: msg("Deleting files, system commands, network use, and connector tools you mark below. Recommended.") },
  { value: "always", title: msg("Before every change"), desc: msg("Every command, file edit and web request waits for the person who started the task.") },
  { value: "never", title: msg("Never"), desc: msg("The agent runs freely inside its folder. Only for trusted, sandboxed setups.") },
];

export default function AdminWorkPage() {
  const t = useT();
  const productName = useProductName();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-work"], queryFn: () => get<AdminWork>("/api/admin/work") });
  const [form, setForm] = useState<WorkSettings | null>(null);
  // What's typed in the hosts box, kept as typed (the form holds the parsed list).
  const [hostsText, setHostsText] = useState<string | null>(null);
  const [foldersText, setFoldersText] = useState<string | null>(null);
  useEffect(() => {
    if (q.data && !form) setForm(q.data.settings);
  }, [q.data, form]);

  const save = useMutation({
    mutationFn: (body: Partial<WorkSettings>) => put<WorkSettings>("/api/admin/work", body),
    onSuccess: (s) => {
      setForm(s);
      void qc.invalidateQueries({ queryKey: ["admin-work"] });
      void qc.invalidateQueries({ queryKey: ["work-info"] });
      toast.success(t("Work AI settings saved"));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const clearNow = useMutation({
    mutationFn: () => post("/api/admin/work/clear-packages"),
    onSuccess: () => toast.success(t("Clearing in the background. You get a notification when it's done.")),
    onError: (e: Error) => toast.error(e.message),
  });
  const testSearch = useMutation({
    mutationFn: (url: string) => post<{ ok: boolean; results?: number; error?: string }>("/api/admin/work/test-search", { url }),
    onSuccess: (r) => (r.ok ? toast.success(t("SearXNG works: {results} results for a test search", { results: r.results })) : toast.error(r.error ?? t("Search failed"))),
    onError: (e: Error) => toast.error(e.message),
  });
  if (!q.data || !form) return <Skeleton className="h-96 rounded-xl" />;
  const d = q.data;
  const dirty = JSON.stringify(form) !== JSON.stringify(d.settings);

  return (
    <div className="space-y-10">
      <PageHeader
        title={t("Work AI")}
        description={t("The agent that carries out tasks: it runs commands and edits files in a private folder per task, on your servers.")}
        actions={
          <Button variant="primary" size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(form)} data-testid="save-work-settings">
            {t("Save changes")}
          </Button>
        }
      />
      {!d.licensed && (
        <Card className="border-warning/40 p-4 text-[13px] text-warning">{t("Work AI isn't included in your license. Settings are kept, but nobody can start tasks until it is.")}</Card>
      )}
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile label={t("Running now")} value={String(d.stats.running)} />
        <StatTile label={t("Queued")} value={String(d.stats.queued)} />
        <StatTile label={t("Tasks this week")} value={String(d.stats.week)} />
      </div>

      <Section title={t("Approvals")} description={t("When the agent stops and asks the person who started the task.")}>
        <div className="grid gap-3 md:grid-cols-3">
          {APPROVALS.map((a) => (
            <button
              key={a.value}
              type="button"
              onClick={() => setForm({ ...form, approvals: a.value })}
              className={cn(
                "rounded-xl border bg-surface p-4 text-left transition-colors",
                form.approvals === a.value ? "border-fg" : "border-border hover:border-border-strong",
              )}
              data-testid={`approvals-${a.value}`}
            >
              <div className="text-[13.5px] text-fg">{t(a.title)}</div>
              <p className="mt-1 text-[12.5px] leading-snug text-fg-subtle">{t(a.desc)}</p>
            </button>
          ))}
        </div>
      </Section>

      <Section title={t("Web search")} description={t("Work AI uses the same web search as Chat. Set the provider in Admin → Settings: SearXNG, Ollama, Brave, Tavily or Serper.")}>
        <Card className="space-y-3 p-5">
          <Field label={t("SearXNG URL")} hint={t("Used only when the provider is SearXNG and Admin → Settings doesn't set its own address. Leave empty for Ollama, Brave, Tavily or Serper.")}>
            <div className="flex gap-2">
              <Input
                value={form.searxngUrl ?? ""}
                onChange={(e) => setForm({ ...form, searxngUrl: e.target.value || null })}
                placeholder="http://searxng:8080"
                data-testid="searxng-url"
              />
              <Button variant="outline" disabled={!form.searxngUrl} loading={testSearch.isPending} onClick={() => form.searxngUrl && testSearch.mutate(form.searxngUrl)}>
                {t("Test")}
              </Button>
            </div>
          </Field>
        </Card>
      </Section>

      {!SUPER_AI_HIDDEN && (
      <Section title={t("Super AI")} description={t("A second engine for tasks: the Claude Code agent loop, running on the same models, so you can compare it with Work AI. It has its own tab, and tasks on it are plain: none of Work AI's checklist, reviewer or extra checks.")}>
        <Card className="divide-y divide-border">
          <div className="flex items-start gap-4 p-5">
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] text-fg">{t("Offer Super AI")}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">
                {d.superAiInstalled
                  ? t("Adds a Super AI tab under Work AI. It uses your Work AI models, quotas and approvals, and runs the Claude Code program on this server. Anthropic's terms apply to that program: check them before offering it to others.")
                  : t("The Claude Code engine isn't installed on this server. It is an optional package of the harness (@anthropic-ai/claude-agent-sdk).")}
              </p>
            </div>
            <Switch checked={form.superAi && d.superAiInstalled} disabled={!d.superAiInstalled || d.isolation === "container"} onCheckedChange={(v) => setForm({ ...form, superAi: v })} label={t("Offer Super AI")} data-testid="super-ai-switch" />
          </div>
        </Card>
      </Section>
      )}

      <Section title={t("Agent AI")} description={t("A third engine for tasks, running on the same models. Fast and light on tokens; like Super AI, its tasks are plain, without Work AI's checklist or reviewer.")}>
        <Card className="divide-y divide-border">
          <div className="flex items-start gap-4 p-5">
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] text-fg">{t("Offer Agent AI")}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">
                {d.agentAiInstalled
                  ? t("Adds an Agent AI tab under Super AI. It uses your Work AI models, quotas and approvals, and runs the Agent AI engine on this server, without plugins or update checks.")
                  : t("The Agent AI engine isn't installed on this server. It is an optional package.")}
              </p>
            </div>
            <Switch checked={form.agentAi && d.agentAiInstalled} disabled={!d.agentAiInstalled || d.isolation === "container"} onCheckedChange={(v) => setForm({ ...form, agentAi: v })} label={t("Offer Agent AI")} data-testid="agent-ai-switch" />
          </div>
        </Card>
      </Section>

      {!COMPUTER_AI_HIDDEN && (
      <Section title={t("Computer AI")} description={t("Tasks that use the screen, mouse and keyboard of the computer {productName} runs on, with a vision model: for apps that have no other way in. Only admins can use it, one task at a time.", { productName })}>
        <Card className="divide-y divide-border">
          <div className="flex items-start gap-4 p-5">
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] text-fg">{t("Offer Computer AI")}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">
                {d.computerAiSupport
                  ? d.computerAiSupport
                  : t("It controls this computer for real: what is open on it, signed in or saved can be used. Turn it on only on a computer set aside for it, or your own. It asks before risky actions; moving the mouse to the top-left corner stops it.")}
              </p>
            </div>
            <Switch checked={form.computerAi && !d.computerAiSupport} disabled={!!d.computerAiSupport || d.isolation === "container"} onCheckedChange={(v) => setForm({ ...form, computerAi: v })} label={t("Offer Computer AI")} data-testid="computer-ai-switch" />
          </div>
        </Card>
      </Section>
      )}

      <Section title={t("Browser")} description={t("A real browser the agent can use for pages that need clicks, forms or JavaScript. It runs on this server, one per task, and does not need SearXNG.")}>
        <Card className="divide-y divide-border">
          <div className="flex items-start gap-4 p-5">
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] text-fg">{t("Let the agent use a browser")}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">
                {d.browserInstalled
                  ? t("It opens pages, clicks and fills in forms. Submitting a form asks the person first (with approvals before risky actions). Screenshots and downloads land in the task's files.")
                  : t("Chromium isn't installed on this server (it is in the {productName} Docker image; elsewhere set BROWSER_PATH).", { productName })}
              </p>
            </div>
            <Switch checked={form.browser && d.browserInstalled} disabled={!d.browserInstalled} onCheckedChange={(v) => setForm({ ...form, browser: v })} label={t("Allow the browser")} />
          </div>
          <div className="p-5">
            <Field
              label={t("Internal sites it may open")}
              hint={t("The browser can't reach your private network (intranet, databases, cloud metadata) unless a host is listed here. One per line; *.example.internal covers its subdomains.")}
            >
              <Textarea
                rows={3}
                value={hostsText ?? form.browserAllowedHosts.join("\n")}
                onChange={(e) => {
                  setHostsText(e.target.value);
                  setForm({ ...form, browserAllowedHosts: e.target.value.split(/[\s,]+/).map((h) => h.trim().toLowerCase()).filter(Boolean) });
                }}
                placeholder="intranet.acme.com\n*.wiki.acme.internal"
                className="font-mono text-[12.5px]"
                data-testid="browser-allowed-hosts"
              />
            </Field>
          </div>
        </Card>
      </Section>

      <Section title={t("Folders")} description={t("Folders on this machine that Work AI and Super AI tasks may work in directly, instead of in a private copy. A task's folder must be inside one of them.")}>
        <Card className="p-5">
          <Field
            label={t("Allowed folders")}
            hint={t("One full path per line, for example E:\\Projects or /data/projects. People type a folder inside one of these in the task box; {productName}'s own data folders can never be used. Empty: tasks use private copies only.", { productName })}
          >
            <Textarea
              rows={4}
              value={foldersText ?? form.folderRoots.join("\n")}
              onChange={(e) => {
                setFoldersText(e.target.value);
                setForm({ ...form, folderRoots: e.target.value.split(/\r?\n/).map((h) => h.trim()).filter(Boolean) });
              }}
              placeholder={"E:\\Projects\n/data/projects"}
              className="font-mono text-[12.5px]"
              data-testid="work-folder-roots"
            />
          </Field>
          <p className="mt-2 text-[12px] text-fg-subtle">
            {t("The task can change, add and delete files in that folder. Where programs can't be confined (Windows, or WORK_SANDBOX=off) it isn't kept inside the folder by the system, only by its instructions.")}
          </p>
        </Card>
      </Section>

      {d.isolation === "container" && (
        <Section title={t("Containers")} description={t("Each task runs in its own container with only its folder, a read-only system and these limits.")}>
          <Card className="grid gap-4 p-5 sm:grid-cols-3" data-testid="container-settings">
            <Field label={t("CPUs per task")}>
              <Input type="number" min={0.25} max={64} step={0.25} value={form.containerCpus} onChange={(e) => setForm({ ...form, containerCpus: Math.max(0.25, Math.min(64, Number(e.target.value) || 1)) })} />
            </Field>
            <Field label={t("Memory per task (MB)")}>
              <Input type="number" min={256} max={262144} step={256} value={form.containerMemoryMb} onChange={(e) => setForm({ ...form, containerMemoryMb: Math.max(256, Math.min(262144, Math.round(Number(e.target.value) || 1024))) })} />
            </Field>
            <Field label={t("Internet")} hint={t("Private addresses are refused, except the internal sites listed under Browser.")}>
              <Select value={form.containerNetwork} onChange={(e) => setForm({ ...form, containerNetwork: e.target.value as WorkSettings["containerNetwork"] })} data-testid="container-network">
                <option value="proxy">{t("Public internet, through {productName}", { productName })}</option>
                <option value="none">{t("None (only {productName} itself)", { productName })}</option>
              </Select>
            </Field>
          </Card>
        </Section>
      )}

      <Section title={t("Limits")}>
        <Card className="divide-y divide-border">
          <div className="flex items-start gap-4 p-5">
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] text-fg">{t("Let commands use the network")}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">
                {t("Off: commands that download, upload or connect elsewhere (pip install, curl, git clone) need approval. Web search and connectors are separate.")}
              </p>
            </div>
            <Switch checked={form.allowNetwork} onCheckedChange={(v) => setForm({ ...form, allowNetwork: v })} label={t("Allow network")} />
          </div>
          <div className="grid gap-4 p-5 sm:grid-cols-3">
            <Field label={t("Tasks working at once (organization)")} hint={t("What your model server can handle; more wait in line, oldest first.")}>
              <Input type="number" min={1} max={500} value={form.maxRunning} onChange={(e) => setForm({ ...form, maxRunning: Math.max(1, Math.min(500, Number(e.target.value) || 1)) })} data-testid="max-running" />
            </Field>
            <Field label={t("Tasks per person at once")} hint={t("More wait in a queue.")}>
              <Input type="number" min={1} max={20} value={form.maxConcurrentPerUser} onChange={(e) => setForm({ ...form, maxConcurrentPerUser: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} />
            </Field>
            <Field label={t("Keep a finished task ready (minutes)")} hint={t("Follow-ups within this time are instant.")}>
              <Input type="number" min={1} max={240} value={form.idleMinutes} onChange={(e) => setForm({ ...form, idleMinutes: Math.max(1, Math.min(240, Number(e.target.value) || 1)) })} />
            </Field>
          </div>
          <div className="grid gap-4 p-5 sm:grid-cols-2" data-testid="work-storage">
            <Field label={t("Remove finished tasks after (days)")} hint={t("Empty: keep them. Pinned tasks, tasks still working and people's own folders are never removed.")}>
              <Input
                type="number"
                min={1}
                max={3650}
                value={form.taskRetentionDays ?? ""}
                onChange={(e) => setForm({ ...form, taskRetentionDays: e.target.value ? Math.max(1, Math.min(3650, Number(e.target.value) || 1)) : null })}
                data-testid="task-retention-days"
              />
            </Field>
            <Field label={t("Storage per person (MB)")} hint={t("Empty: no limit. Over it, new tasks wait until the person deletes old ones.")}>
              <Input
                type="number"
                min={10}
                value={form.taskStorageMbPerUser ?? ""}
                onChange={(e) => setForm({ ...form, taskStorageMbPerUser: e.target.value ? Math.max(10, Number(e.target.value) || 10) : null })}
                data-testid="task-storage-mb"
              />
            </Field>
          </div>
          <div className="flex items-start gap-4 p-5" data-testid="work-clear-packages">
            <div className="min-w-0 flex-1">
              <div className="text-[13.5px] text-fg">{t("Clear packages and project copies when a task has ended")}</div>
              <p className="mt-1 text-[12.5px] leading-relaxed text-fg-subtle">
                {t("Packages and caches (such as node_modules) can be downloaded again, and unchanged copies of the project's files are copied again when the task continues. The task's code and files stay, and pinned tasks aren't touched.")}
              </p>
              <Button variant="ghost" size="sm" className="-ml-2 mt-2" onClick={() => clearNow.mutate()} disabled={clearNow.isPending}>
                {t("Clear older tasks now")}
              </Button>
            </div>
            <Switch checked={form.clearPackages} onCheckedChange={(v) => setForm({ ...form, clearPackages: v })} label={t("Clear packages and project copies when a task has ended")} />
          </div>
        </Card>
      </Section>

      <ConnectorsSection />
    </div>
  );
}
