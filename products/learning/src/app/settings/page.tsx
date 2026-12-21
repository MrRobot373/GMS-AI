"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bot, CircleAlert, CircleCheck, Globe, KeyRound, Loader2, PlayCircle, Settings2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { TopBar } from "@/components/frame";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { Field, Input, Select } from "@/components/ui/field";
import { formatTokens } from "@/components/ui/format";
import type { WebProvider } from "@/engine/schemas";
import { get, post, put, useSettings, WEB_PROVIDER_NAMES, type PublicSettings } from "@/lib/client";

/** Where people usually point the model setting: one click fills the address. */
const PRESETS = [
  { name: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4.1" },
  { name: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "anthropic/claude-sonnet-4.5" },
  { name: "Groq", url: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile" },
  { name: "DeepSeek", url: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  { name: "Ollama (this computer)", url: "http://localhost:11434/v1", model: "qwen3:32b" },
  { name: "LM Studio (this computer)", url: "http://localhost:1234/v1", model: "" },
];

const PROVIDER_HELP: Record<WebProvider, string> = {
  tavily: "Made for AI research; returns each page's text. Free tier available at tavily.com.",
  brave: "Brave's independent index. Key from api.search.brave.com.",
  serper: "Google results through serper.dev.",
  searxng: "Your own SearXNG server: searches never leave it. JSON output must be enabled in its settings.",
  ollama: "Ollama's web search API (a key from ollama.com).",
};

type TestResult = { ok: boolean; latencyMs: number; reply?: string; error?: string; results?: { title: string; url: string }[]; source?: string };

export default function SettingsPage() {
  const s = useSettings();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TopBar icon={<Settings2 />} title="Settings" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl space-y-6 px-4 py-8 sm:px-8">
          <div>
            <h1 className="font-serif text-[30px] leading-tight tracking-[-0.02em]">Settings</h1>
            <p className="mt-1 text-[13px] text-fg-subtle">
              Your own keys, used only from this computer. They're stored encrypted and never shown again: you see only whether a key is set and its last four characters.
            </p>
          </div>
          {s.data ? (
            <>
              <ModelCard s={s.data} />
              <WebCard s={s.data} />
              <VideoCard s={s.data} />
              <UsageCard />
            </>
          ) : (
            <div className="flex items-center gap-2 text-[13px] text-fg-muted">
              <Loader2 className="size-4 animate-spin" /> Loading…
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function Card({ icon, title, description, children }: { icon: ReactNode; title: string; description: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-border bg-surface p-5">
      <div className="flex items-start gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-fg-muted [&>svg]:size-4">{icon}</span>
        <div className="min-w-0">
          <h2 className="text-[15px] font-medium text-fg">{title}</h2>
          <p className="mt-0.5 text-[12.5px] text-fg-subtle">{description}</p>
        </div>
      </div>
      <div className="mt-5 space-y-4">{children}</div>
    </section>
  );
}

/** A key: a password field. Empty keeps the saved key; "Remove" deletes it. */
function KeyInput({ info, value, onChange, onRemove, placeholder }: { info: PublicSettings["model"]["apiKey"]; value: string; onChange: (v: string) => void; onRemove: () => void; placeholder: string }) {
  return (
    <div className="flex items-center gap-2">
      <Input type="password" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} placeholder={info.set ? `Saved${info.last4 ? ` (…${info.last4})` : ""}: type a new one to replace it` : placeholder} />
      {info.set && (
        <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
          Remove
        </Button>
      )}
    </div>
  );
}

function useSave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: unknown) => put<PublicSettings>("/api/settings", body),
    onSuccess: (data) => {
      qc.setQueryData(["settings"], data);
      toast.success("Saved");
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

function TestButton({ kind, disabled }: { kind: "model" | "fastModel" | "web" | "videos"; disabled?: boolean }) {
  const [r, setR] = useState<TestResult | null>(null);
  const test = useMutation({ mutationFn: () => post<TestResult>("/api/settings/test", { kind }), onSuccess: setR, onError: (e: Error) => setR({ ok: false, latencyMs: 0, error: e.message }) });
  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" size="sm" onClick={() => test.mutate()} loading={test.isPending} disabled={disabled}>
        Test
      </Button>
      {r && (
        <div role="status" className={cn("rounded-lg border px-3 py-2 text-[12.5px]", r.ok ? "border-success/30 bg-success-soft text-success" : "border-danger/30 bg-danger-soft text-danger")}>
          <div className="flex items-start gap-1.5">
            {r.ok ? <CircleCheck className="mt-0.5 size-3.5 shrink-0" /> : <CircleAlert className="mt-0.5 size-3.5 shrink-0" />}
            <span className="min-w-0">
              {r.ok ? `Works (${(r.latencyMs / 1000).toFixed(1)} s)${r.reply ? `: it answered "${r.reply}"` : ""}${r.source ? ` using ${r.source === "api" ? "the YouTube API" : "yt-dlp"}` : ""}.` : r.error}
            </span>
          </div>
          {r.results && r.results.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 pl-5 text-fg-muted">
              {r.results.map((x) => (
                <li key={x.url} className="truncate">
                  {x.title}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function ModelCard({ s }: { s: PublicSettings }) {
  const save = useSave();
  const [baseUrl, setBaseUrl] = useState(s.model.baseUrl);
  const [model, setModel] = useState(s.model.model);
  const [fastModel, setFastModel] = useState(s.model.fastModel);
  const [key, setKey] = useState("");
  useEffect(() => setKey(""), [s.model.apiKey.set, s.model.apiKey.last4]);
  const dirty = baseUrl !== s.model.baseUrl || model !== s.model.model || fastModel !== s.model.fastModel || key !== "";
  return (
    <Card icon={<Bot />} title="Model" description="The model that designs courses and writes lessons. Any OpenAI-compatible server: a cloud provider, or a model running on this computer.">
      <div className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => (
          <button
            key={p.name}
            type="button"
            onClick={() => {
              setBaseUrl(p.url);
              if (p.model && !model) setModel(p.model);
            }}
            className={cn("rounded-full border px-2.5 py-1 text-[12px] transition-colors", baseUrl === p.url ? "border-fg text-fg" : "border-border text-fg-muted hover:border-border-strong hover:text-fg")}
          >
            {p.name}
          </button>
        ))}
      </div>
      <Field label="Server address" hint="Usually ends in /v1.">
        <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.openai.com/v1" data-testid="model-url" />
      </Field>
      <Field label="API key" hint="Leave empty for a local server that needs none.">
        <KeyInput info={s.model.apiKey} value={key} onChange={setKey} onRemove={() => save.mutate({ model: { apiKey: null } })} placeholder="sk-…" />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Model" hint="The strongest you have: lessons are long and exact.">
          <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="gpt-4.1" data-testid="model-name" />
        </Field>
        <Field label="Fast model (optional)" hint="For small jobs: search queries, picking videos. Empty: the main model.">
          <Input value={fastModel} onChange={(e) => setFastModel(e.target.value)} placeholder="gpt-4.1-mini" />
        </Field>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="primary" size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({ model: { baseUrl, model, fastModel, ...(key ? { apiKey: key } : {}) } })} data-testid="save-model">
          Save
        </Button>
        <TestButton kind="model" disabled={dirty || !s.ready} />
      </div>
    </Card>
  );
}

function WebCard({ s }: { s: PublicSettings }) {
  const save = useSave();
  const [provider, setProvider] = useState<WebProvider | "">(s.web.provider ?? "");
  const [url, setUrl] = useState(s.web.url);
  const [key, setKey] = useState("");
  useEffect(() => setKey(""), [s.web.apiKey.set, s.web.apiKey.last4]);
  const dirty = provider !== (s.web.provider ?? "") || url !== s.web.url || key !== "";
  return (
    <Card
      icon={<Globe />}
      title="Web search"
      description="Lessons are written from the best web pages about them, and key facts are researched before the outline. Without web search, lessons come from the model's own knowledge and say so."
    >
      <Field label="Provider">
        <Select value={provider} onChange={(e) => setProvider(e.target.value as WebProvider | "")}>
          <option value="">None</option>
          {(Object.keys(WEB_PROVIDER_NAMES) as WebProvider[]).map((p) => (
            <option key={p} value={p}>
              {WEB_PROVIDER_NAMES[p]}
            </option>
          ))}
        </Select>
      </Field>
      {provider && <p className="-mt-2 text-[12px] text-fg-subtle">{PROVIDER_HELP[provider]}</p>}
      {provider === "searxng" && (
        <Field label="Server address">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://localhost:8080" />
        </Field>
      )}
      {provider && (
        <Field label={provider === "searxng" ? "Key (optional, for a gate in front of it)" : "API key"}>
          <KeyInput info={s.web.apiKey} value={key} onChange={setKey} onRemove={() => save.mutate({ web: { apiKey: null } })} placeholder="Paste the key" />
        </Field>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="primary" size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({ web: { provider: provider || null, url, ...(key ? { apiKey: key } : {}) } })}>
          Save
        </Button>
        <TestButton kind="web" disabled={dirty || !s.web.provider} />
      </div>
    </Card>
  );
}

function VideoCard({ s }: { s: PublicSettings }) {
  const save = useSave();
  const [source, setSource] = useState(s.videos.source);
  const [path, setPath] = useState(s.videos.ytDlpPath);
  const [key, setKey] = useState("");
  useEffect(() => setKey(""), [s.videos.apiKey.set, s.videos.apiKey.last4]);
  const dirty = source !== s.videos.source || path !== s.videos.ytDlpPath || key !== "";
  return (
    <Card icon={<PlayCircle />} title="Videos" description="Up to seven real YouTube videos per lesson, picked by the model from YouTube's own search results. Links are only ever built from YouTube's video IDs.">
      <Field label="Source">
        <Select value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
          <option value="auto">Automatic: the YouTube API key if set, else yt-dlp</option>
          <option value="api">YouTube Data API (needs a key)</option>
          <option value="ytdlp">yt-dlp (free, must be installed)</option>
          <option value="off">No videos</option>
        </Select>
      </Field>
      {source !== "off" && source !== "ytdlp" && (
        <Field label="YouTube Data API key" hint="From Google Cloud Console: enable YouTube Data API v3 and create an API key.">
          <KeyInput info={s.videos.apiKey} value={key} onChange={setKey} onRemove={() => save.mutate({ videos: { apiKey: null } })} placeholder="AIza…" />
        </Field>
      )}
      {source !== "off" && source !== "api" && (
        <Field label="yt-dlp program (optional)" hint="Empty: yt-dlp on your PATH.">
          <Input value={path} onChange={(e) => setPath(e.target.value)} placeholder="C:\Tools\yt-dlp.exe" />
        </Field>
      )}
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="primary" size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate({ videos: { source, ytDlpPath: path, ...(key ? { apiKey: key } : {}) } })}>
          Save
        </Button>
        <TestButton kind="videos" disabled={dirty || source === "off"} />
      </div>
    </Card>
  );
}

const KIND_NAMES: Record<string, string> = { facts: "Key facts", outline: "Outlines", lesson: "Lessons", queries: "Search queries", videos: "Video picks", latest: "Latest developments" };

function UsageCard() {
  const q = useQuery({ queryKey: ["usage"], queryFn: () => get<{ byKind: { kind: string; calls: number; input: number; output: number; seconds: number }[] }>("/api/usage") });
  const rows = q.data?.byKind ?? [];
  const total = rows.reduce((n, r) => n + r.input + r.output, 0);
  return (
    <Card icon={<KeyRound />} title="What it has used" description="Every model call is recorded here, on your computer, so you can see what courses cost on your own plan.">
      {rows.length === 0 ? (
        <p className="text-[13px] text-fg-subtle">Nothing yet.</p>
      ) : (
        <table className="w-full text-[13px]">
          <thead>
            <tr className="text-left text-[12px] text-fg-subtle">
              <th className="py-1 font-normal">Kind</th>
              <th className="py-1 text-right font-normal">Calls</th>
              <th className="py-1 text-right font-normal">Tokens in</th>
              <th className="py-1 text-right font-normal">Tokens out</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.kind} className="border-t border-border">
                <td className="py-1.5 text-fg">{KIND_NAMES[r.kind] ?? r.kind}</td>
                <td className="py-1.5 text-right tabular-nums text-fg-muted">{r.calls}</td>
                <td className="py-1.5 text-right tabular-nums text-fg-muted">{formatTokens(r.input)}</td>
                <td className="py-1.5 text-right tabular-nums text-fg-muted">{formatTokens(r.output)}</td>
              </tr>
            ))}
            <tr className="border-t border-border-strong">
              <td className="py-1.5 font-medium text-fg">Total</td>
              <td />
              <td colSpan={2} className="py-1.5 text-right font-medium tabular-nums text-fg">
                {formatTokens(total)} tokens
              </td>
            </tr>
          </tbody>
        </table>
      )}
    </Card>
  );
}
