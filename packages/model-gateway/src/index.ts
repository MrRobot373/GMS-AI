/**
 * Model Gateway provider layer. See docs/01-foundation.md §5.
 * Every model call goes through here so usage can be metered in one place.
 * Access checks and quota enforcement live in the API, which wraps these calls.
 */
import { estimateTokens, type ProviderType } from "@aatmiq/shared";

export { countTokens, fitToWindow, IMAGE_TOKENS } from "./fit";
import { IMAGE_TOKENS } from "./fit";

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /** Present on an assistant turn that called tools. */
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  /** Present on a tool result, matching the call's id. */
  tool_call_id?: string;
  /** Pictures for the model to look at with this (user) message, as `data:` URLs. Only for models that read images. */
  images?: string[];
}

/** Messages as OpenAI-compatible servers take them: a message with pictures becomes text and `image_url` parts. */
function toWire(messages: ChatMessage[]) {
  return messages.map(({ images, ...m }) =>
    images?.length ? { ...m, content: [{ type: "text", text: m.content }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))] } : m,
  );
}

/** A function the model may call. OpenAI-compatible `tools` entry. */
export interface FunctionTool {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ProviderConfig {
  type: ProviderType;
  baseUrl?: string | null;
  /** One key, or several (one per line or comma-separated): calls move to the next when one hits a limit. */
  apiKey?: string | null;
  /** Identifies the provider for key rotation state (defaults to its base URL). */
  id?: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** true when the provider did not report usage and we estimated it. */
  estimated: boolean;
}

export type StreamEvent =
  | { type: "delta"; text: string }
  /** The model's thinking, before its answer (not part of the answer). */
  | { type: "reasoning"; text: string }
  /** Assembled tool calls from this turn (arguments are the full JSON string). */
  | { type: "tool_calls"; calls: { id: string; name: string; arguments: string }[] }
  | { type: "done"; usage: Usage; finishReason: string | null };

export interface StreamOptions {
  signal?: AbortSignal;
  temperature?: number;
  maxTokens?: number;
  /** Turn thinking on or off, for models that can switch it (undefined: the server's default). */
  thinking?: boolean;
  /** Functions the model may call. Omitted when empty. */
  tools?: FunctionTool[];
  /** Extra request fields for this server (for example num_ctx for Ollama). */
  extraBody?: Record<string, unknown>;
}

/**
 * Request fields that turn thinking on or off: Ollama takes a reasoning effort ("none" is off),
 * vLLM passes the switch to the model's chat template (Qwen3, Nemotron 3, Gemma 4 read enable_thinking).
 */
export function thinkingParams(cfg: ProviderConfig, thinking: boolean | undefined): Record<string, unknown> {
  if (thinking === undefined || cfg.type === "mock") return {};
  if (cfg.type === "ollama") return { reasoning_effort: thinking ? "high" : "none" };
  // vLLM and llama.cpp switch through the chat template; LiteLLM in front of Ollama only through reasoning_effort, so
  // "off" sends both (a server that refuses "none" is asked again without it, below).
  return thinking ? { chat_template_kwargs: { enable_thinking: true } } : { chat_template_kwargs: { enable_thinking: false }, reasoning_effort: "none" };
}

export interface ProviderTestResult {
  ok: boolean;
  latencyMs: number;
  models: string[];
  error?: string;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    public readonly status = 502,
  ) {
    super(message);
  }
}

function trimSlash(s: string): string {
  return s.replace(/\/+$/, "");
}

/** OpenAI-compatible base URL (ending in /v1) for a provider. */
export function openAiBase(cfg: ProviderConfig): string {
  if (!cfg.baseUrl) throw new GatewayError("Provider has no base URL", 400);
  const base = trimSlash(cfg.baseUrl);
  if (cfg.type === "ollama") return base.endsWith("/v1") ? base : `${base}/v1`;
  return base;
}

/* ───────────── API keys and rotation ───────────── */

/** The provider's keys, in order. */
export function keysOf(cfg: ProviderConfig): string[] {
  return (cfg.apiKey ?? "")
    .split(/[\n,]+/)
    .map((k) => k.trim())
    .filter(Boolean);
}

interface PoolState {
  current: number;
  /** key → time it may be used again */
  restUntil: Map<string, number>;
  lastError: Map<string, string>;
}
const pools = new Map<string, PoolState>();
const poolOf = (cfg: ProviderConfig) => {
  const id = cfg.id ?? cfg.baseUrl ?? cfg.type;
  let p = pools.get(id);
  if (!p) pools.set(id, (p = { current: 0, restUntil: new Map(), lastError: new Map() }));
  return p;
};

/** Statuses that mean "this key can't be used right now", so another key may work. */
const KEY_PROBLEM = new Set([401, 402, 403, 429]);

/** When the body says the limit resets ("Limit resets at: 2026-11-25 23:58:28 UTC", as LiteLLM writes it), in ms from now. */
function resetsIn(body: string): number {
  const m = /resets? at:?\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*(UTC|Z|GMT)?/i.exec(body);
  return m ? Date.parse(`${m[1]}T${m[2]}Z`) - Date.now() : NaN;
}

/** How long a key rests after a problem. */
export function restFor(status: number, retryAfter: string | null, body: string): number {
  const after = retryAfter ? (/^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : resetsIn(body);
  if (Number.isFinite(after) && after > 0) return Math.min(after + (retryAfter ? 0 : 1000), 7 * 86_400_000);
  if (status === 429 || status === 402) return /week/i.test(body) ? 86_400_000 : /day|daily/i.test(body) ? 6 * 3_600_000 : 15 * 60_000;
  return 6 * 3_600_000; // 401/403: wrong or revoked key
}

/** Key usage, for admins: how many keys, how many usable now, and why the others rest. */
export function keyStatus(cfg: ProviderConfig) {
  const keys = keysOf(cfg);
  const pool = poolOf(cfg);
  const now = Date.now();
  return {
    total: keys.length,
    available: keys.filter((k) => (pool.restUntil.get(k) ?? 0) <= now).length,
    resting: keys
      .map((k, i) => ({ index: i + 1, until: pool.restUntil.get(k) ?? 0, reason: pool.lastError.get(k) ?? null }))
      .filter((r) => r.until > now)
      .map((r) => ({ index: r.index, until: new Date(r.until).toISOString(), reason: r.reason })),
  };
}

/** Forget rotation state (tests). */
export function resetKeyPools() {
  pools.clear();
}

/**
 * fetch() with the provider's keys: uses the current key and, when the provider answers that this
 * key is out of quota or not accepted (401/402/403/429), rests it and tries the next. Status and
 * headers arrive before the body, so streamed answers never mix keys. When every key is held by a
 * short limit (requests per minute), it waits for the first to reset and tries once more; with no
 * usable key left the last answer is returned as is.
 */
/**
 * fetch(), with a network failure (refused, unknown host, no route, TLS) turned into a GatewayError people can read,
 * not "fetch failed". Stopping (abort) passes through.
 */
async function reach(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (e) {
    if ((e as Error)?.name === "AbortError" || init.signal?.aborted) throw e;
    throw new GatewayError("Couldn't reach the model server. It may be down or not reachable from here: try again in a minute, or ask your admin to check it.", 503);
  }
}

export async function fetchWithKeys(cfg: ProviderConfig, url: string, init: RequestInit & { headers?: Record<string, string> } = {}, waited = false): Promise<Response> {
  const keys = keysOf(cfg);
  if (keys.length === 0) return reach(url, init);
  const pool = poolOf(cfg);
  const now = Date.now();
  // Start from the current key, skipping resting ones; if all rest, try the one that wakes first.
  const order = keys.map((_, i) => (pool.current + i) % keys.length);
  const ready = order.filter((i) => (pool.restUntil.get(keys[i]!) ?? 0) <= now);
  const tryOrder = ready.length ? ready : [...order].sort((a, b) => (pool.restUntil.get(keys[a]!) ?? 0) - (pool.restUntil.get(keys[b]!) ?? 0)).slice(0, 1);
  let last: Response | null = null;
  for (const i of tryOrder) {
    const key = keys[i]!;
    const res = await reach(url, { ...init, headers: { ...(init.headers ?? {}), authorization: `Bearer ${key}` } });
    if (!KEY_PROBLEM.has(res.status)) {
      pool.current = i;
      pool.restUntil.delete(key);
      return res;
    }
    const body = await res.clone().text().catch(() => "");
    pool.restUntil.set(key, Date.now() + restFor(res.status, res.headers.get("retry-after"), body));
    pool.lastError.set(key, `${res.status} ${body.replace(/\s+/g, " ").slice(0, 120)}`.trim());
    pool.current = (i + 1) % keys.length;
    if (last) await last.body?.cancel().catch(() => undefined);
    last = res;
  }
  // A per-minute limit on every key (one key on a team's own server, 60 requests a minute): wait for it, don't fail.
  const wake = Math.min(...keys.map((k) => pool.restUntil.get(k) ?? 0)) - Date.now();
  if (!waited && last!.status === 429 && wake <= SHORT_LIMIT_WAIT_MS && !init.signal?.aborted) {
    await last!.body?.cancel().catch(() => undefined);
    await new Promise<void>((r) => {
      const t = setTimeout(r, Math.max(wake, 500));
      init.signal?.addEventListener("abort", () => (clearTimeout(t), r()), { once: true });
    });
    for (const k of keys) if ((pool.restUntil.get(k) ?? 0) <= Date.now() + 1000) pool.restUntil.delete(k);
    return fetchWithKeys(cfg, url, init, true);
  }
  return last!;
}

/** The longest a request waits for a rate limit to reset before giving up. */
const SHORT_LIMIT_WAIT_MS = 30_000;

function headers(_cfg: ProviderConfig): Record<string, string> {
  return { "content-type": "application/json" };
}

/** Parse a server-sent-events body into JSON payloads of `data:` lines. */
export async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:")) {
        const data = line.slice(5).trim();
        if (data && data !== "[DONE]") yield data;
      }
    }
  }
  const rest = buf.trim();
  if (rest.startsWith("data:")) {
    const data = rest.slice(5).trim();
    if (data && data !== "[DONE]") yield data;
  }
}

async function* streamOpenAiCompatible(
  cfg: ProviderConfig,
  modelKey: string,
  messages: ChatMessage[],
  opts: StreamOptions,
): AsyncGenerator<StreamEvent> {
  const body = {
    model: modelKey,
    messages: toWire(messages),
    stream: true,
    stream_options: { include_usage: true },
    ...(opts.temperature !== undefined && { temperature: opts.temperature }),
    ...(opts.maxTokens !== undefined && { max_tokens: opts.maxTokens }),
    ...(opts.tools?.length ? { tools: opts.tools, tool_choice: "auto" } : {}),
    ...thinkingParams(cfg, opts.thinking),
    ...opts.extraBody,
  };
  const post = (b: Record<string, unknown>) =>
    fetchWithKeys(cfg, `${openAiBase(cfg)}/chat/completions`, { method: "POST", headers: headers(cfg), signal: opts.signal, body: JSON.stringify(b) });
  let res = await post(body);
  // A server that only knows low/medium/high (some vLLM versions) refuses reasoning_effort "none": ask without it.
  if (res.status === 400 && "reasoning_effort" in body && body.reasoning_effort === "none") {
    const text = await res.clone().text().catch(() => "");
    if (/reasoning_effort/i.test(text)) {
      const { reasoning_effort: _drop, ...rest } = body as Record<string, unknown>;
      res = await post(rest);
    }
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => "");
    // Still limited after waiting: say so plainly (the server's own text names its key).
    if (res.status === 429 && !/week|day|daily|quota|credit/i.test(text)) throw new GatewayError("The model server is busy: it has reached its limit of requests a minute. Try again in a minute.", 429);
    throw new GatewayError(`Provider returned ${res.status}: ${text.slice(0, 300)}`, 502);
  }

  let output = "";
  let usage: Usage | null = null;
  let finishReason: string | null = null;
  const toolCalls = new Map<number, { id: string; name: string; arguments: string }>();
  for await (const data of parseSse(res.body)) {
    let json: {
      choices?: {
      delta?: {
        content?: string | null;
        reasoning_content?: string | null;
        reasoning?: string | null;
        tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
      };
      finish_reason?: string | null;
    }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
    };
    try {
      json = JSON.parse(data);
    } catch {
      continue;
    }
    const choice = json.choices?.[0];
    // vLLM's reasoning parsers send thinking as reasoning_content, Ollama as reasoning.
    const thought = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
    if (thought) yield { type: "reasoning", text: thought };
    const text = choice?.delta?.content;
    if (text) {
      output += text;
      yield { type: "delta", text };
    }
    for (const part of choice?.delta?.tool_calls ?? []) {
      const i = part.index ?? 0;
      const cur = toolCalls.get(i) ?? { id: "", name: "", arguments: "" };
      if (part.id) cur.id = part.id;
      // OpenAI sends a tool's name once; some servers (Ollama behind LiteLLM) repeat it in every chunk: appending would
      // make "run_pythonrun_python". A name that is only a repeat of the one so far is ignored.
      const piece = part.function?.name;
      if (piece && piece !== cur.name) cur.name += piece;
      if (part.function?.arguments) cur.arguments += part.function.arguments;
      toolCalls.set(i, cur);
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (json.usage && typeof json.usage.prompt_tokens === "number") {
      usage = {
        inputTokens: json.usage.prompt_tokens,
        outputTokens: json.usage.completion_tokens ?? 0,
        estimated: false,
      };
    }
  }
  if (toolCalls.size) {
    yield {
      type: "tool_calls",
      calls: [...toolCalls.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, c]) => ({ ...c, name: collapseRepeat(c.name), arguments: firstJsonObject(c.arguments) })),
    };
  }
  yield { type: "done", usage: usage ?? estimateUsage(messages, output), finishReason };
}

/** "run_pythonrun_python" → "run_python": a name sent again by every chunk and joined. */
export function collapseRepeat(name: string): string {
  const n = name.length;
  for (let k = 2; k <= 4; k++) {
    if (n % k === 0 && name.slice(0, n / k).repeat(k) === name && n / k >= 3) return name.slice(0, n / k);
  }
  return name;
}

/**
 * A tool call's arguments as one JSON value. Some servers send the whole arguments again in each chunk, so joined they
 * read `{"a":1}{"a":1}`, which the next request to the provider rejects ("Extra data"). The first complete object is kept;
 * anything already valid, or with no complete object, is left as it is.
 */
export function firstJsonObject(args: string): string {
  const text = args.trim();
  if (!text) return "{}";
  try {
    JSON.parse(text);
    return text;
  } catch {
    // fall through
  }
  const start = text.indexOf("{");
  if (start < 0) return args;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i]!;
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      const one = text.slice(start, i + 1);
      try {
        JSON.parse(one);
        return one;
      } catch {
        return args;
      }
    }
  }
  return args;
}

export function estimateUsage(messages: ChatMessage[], output: string): Usage {
  const input = messages.reduce((n, m) => n + estimateTokens(m.content) + (m.images?.length ?? 0) * IMAGE_TOKENS + 4, 0);
  return { inputTokens: input, outputTokens: estimateTokens(output), estimated: true };
}

/* ───────────── Mock provider (dev/demo only) ───────────── */

function mockReply(messages: ChatMessage[]): string {
  const last = [...messages].reverse().find((m) => m.role === "user")?.content ?? "";
  const sys = messages.find((m) => m.role === "system")?.content ?? "";
  // GEM AI Learning asks for JSON (a course outline or a lesson): the demo model writes a valid one.
  if (sys.includes("<<GEM:OUTLINE>>") || sys.includes("<<GEM:LESSON>>")) return mockLearning(sys, messages.filter((m) => m.role === "user").map((m) => m.content).join("\n"));
  // The lesson check: the demo model finds nothing to correct and hands the lesson back.
  if (sys.includes("<<GEM:CHECK>>")) return mockCheck(messages.find((m) => m.role === "user")?.content ?? "");
  // Lesson pictures: the demo model can't judge them, so it asks for none.
  if (sys.includes("<<GEM:PICTURES>>")) return JSON.stringify({ pictures: [] });
  // Lesson videos: the demo model keeps the candidates in search order.
  if (sys.includes("<<GEM:VIDEOS>>")) return mockVideoPicks(messages.find((m) => m.role === "user")?.content ?? "");
  const proj = /This chat is in the project "([^"]+)"(\. Follow the project's instructions)?/.exec(sys);
  const note = proj ? [`_Project **${proj[1]}**${proj[2] ? ", following its instructions" : ""}._`, ""] : [];
  // A GEM AI calculator ran: the demo model repeats its results (a real model explains them).
  const calcBlock = /<calculator>\n[\s\S]*?"([^"]+)"[\s\S]*?\nInputs: ([^\n]*)\nResults: ([^\n]*)\nAssumptions: ([^\n]*)/.exec(sys);
  if (calcBlock) {
    return [
      ...note,
      `The tested **${calcBlock[1]}** calculator worked this out (demo model; a real model explains the result in more depth):`,
      "",
      ...calcBlock[3]!.split("; ").map((r) => `- ${r}`),
      "",
      `From: ${calcBlock[2]}`,
      "",
      `Assumptions: ${calcBlock[4]}`,
    ].join("\n");
  }
  const sources = [...sys.matchAll(/\[(\d+)\] ([^\n]+)\n([\s\S]*?)(?=\n\n---\n\n|\n<\/sources>)/g)];
  if (sources.length) {
    const lines = sources.slice(0, 3).map((m) => {
      const text = m[3]!.replace(/\s+/g, " ").trim();
      return `- ${text.slice(0, 160)}${text.length > 160 ? "…" : ""} [${m[1]}]`;
    });
    return [
      ...note,
      `Here's what your documents say about _"${last.slice(0, 120)}"_ (demo model, quoting the most relevant passages):`,
      "",
      ...lines,
      "",
      `Connect a real model in **Admin → Models** for full answers.`,
    ].join("\n");
  }
  return [
    ...note,
    `This is a reply from the **Aatmiq demo model**. It runs locally and never leaves this server.`,
    ``,
    `You said: _"${last.slice(0, 160)}${last.length > 160 ? "…" : ""}"_`,
    ``,
    `Connect a real model (Ollama, vLLM or any OpenAI-compatible endpoint) in **Admin → Models** to get real answers. Meanwhile, here is some formatting to check the renderer:`,
    ``,
    `1. Streaming works token by token`,
    `2. Usage is metered against your quota`,
    `3. Code blocks render with syntax styling:`,
    ``,
    "```ts",
    `const answer = await aatmiq.chat({ model: "your-own-model" });`,
    "```",
  ].join("\n");
}

/** A demo course outline or lesson in the shape GEM AI validates (docs/15-gem-ai.md). Demo only. */
function mockLearning(sys: string, user: string): string {
  // For tests of malformed output: the demo model can be told to misbehave.
  if (user.includes("mock:malformed")) return "Sorry, here is some prose instead of the JSON you asked for.";
  const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(user)?.[1]?.trim() ?? "";
  const topic = field("Topic") || "the topic";
  const level = (field("Level").split(/[:\s]/)[0] || "basic") as "basic" | "intermediate" | "advanced";
  if (sys.includes("<<GEM:OUTLINE>>")) {
    const mod = (n: number, title: string) => ({
      title,
      summary: `Part ${n} of the demo course on ${topic}.`,
      lessons: [
        { title: `${title}: the essentials`, summary: `What ${title.toLowerCase()} means for ${topic}.` },
        { title: `${title}: a worked example`, summary: `Numbers worked through step by step.` },
      ],
    });
    return JSON.stringify({
      title: `${topic} (${level})`,
      description: `A demo course on ${topic}, written by the Aatmiq demo model. Connect a real model in Admin → Models for real lessons.`,
      prerequisites: level === "basic" ? [] : ["Basic circuit analysis"],
      modules: [mod(1, "Fundamentals"), mod(2, "Analysis"), mod(3, "Practice")],
    });
  }
  const lesson = field("Lesson") || "Lesson";
  return [
    "```json",
    JSON.stringify(
      {
        title: lesson,
        objectives: [`Explain the idea behind ${lesson.toLowerCase()}`, "Apply one formula with units", "Spot a common mistake"],
        prerequisites: ["Ohm's law"],
        theory: `This demo lesson on ${topic} was written by the Aatmiq demo model, which runs on this server. Connect a real model in Admin → Models to get real teaching material.`,
        explanation: `The explanation of ${lesson} goes here. A real model explains the concept step by step, at the ${level} level, using engineering examples from ${topic}.`,
        equations: [
          {
            name: "Ohm's law",
            expression: "V = I·R",
            latex: "V = I R",
            symbols: [
              { symbol: "V", meaning: "voltage across the resistor", unit: "V" },
              { symbol: "I", meaning: "current through it", unit: "A" },
              { symbol: "R", meaning: "resistance", unit: "Ω" },
            ],
            validity: "Linear (ohmic) resistors at constant temperature; DC or AC RMS with a resistive load.",
          },
        ],
        workedExample: { problem: "A 12 V supply drives a 4 Ω resistor. What current flows?", given: ["V = 12 V", "R = 4 Ω"], steps: ["I = V / R", "I = 12 V / 4 Ω"], answer: "I = 3 A" },
        diagrams: [{ title: "Simple resistive circuit", description: "A source in series with one resistor.", reference: "Any introductory circuits textbook, e.g. Hayt, Engineering Circuit Analysis, chapter 2" }],
        commonMistakes: ["Mixing up kΩ and Ω", "Using peak instead of RMS values with AC"],
        videoQueries: [`${topic} ${lesson}`],
        references: [{ title: "Engineering Circuit Analysis", author: "Hayt, Kemmerly and Durbin", kind: "book" }],
        takeaways: ["V = I·R holds for linear resistors", "Always carry units through a calculation"],
      },
      null,
      2,
    ),
    "```",
  ].join("\n");
}

/** A lesson check with nothing to correct, in the shape GEM AI validates. Demo only. */
function mockCheck(user: string): string {
  const lesson = /<lesson>\n([\s\S]*?)\n<\/lesson>/.exec(user)?.[1];
  if (!lesson) return "There was no lesson to check.";
  return ["```json", `{"issues": [], "lesson": ${lesson}, "calcChecks": []}`, "```"].join("\n");
}

/** Video picks in search order, up to seven, in the shape GEM AI validates. Demo only. */
function mockVideoPicks(user: string): string {
  const n = [...user.matchAll(/^\[(\d+)\] /gm)].map((m) => Number(m[1])).slice(0, 7);
  return JSON.stringify({ picks: n.map((index) => ({ index, why: "Picked by the demo model, in search order." })) });
}

async function* streamMock(
  messages: ChatMessage[],
  opts: StreamOptions,
): AsyncGenerator<StreamEvent> {
  const reply = mockReply(messages);
  const parts = reply.match(/\S+\s*|\s+/g) ?? [reply];
  // JSON for GEM AI Learning isn't shown as it streams, so it comes at once.
  const typed = !/^(\{|```json)/.test(reply);
  for (const p of parts) {
    if (opts.signal?.aborted) break;
    if (typed) await new Promise((r) => setTimeout(r, 12));
    yield { type: "delta", text: p };
  }
  const usage = estimateUsage(messages, reply);
  yield { type: "done", usage: { ...usage, estimated: false }, finishReason: "stop" };
}

/* ───────────── Public API ───────────── */

export function streamChat(
  cfg: ProviderConfig,
  modelKey: string,
  messages: ChatMessage[],
  opts: StreamOptions = {},
): AsyncGenerator<StreamEvent> {
  if (cfg.type === "mock") return streamMock(messages, opts);
  return streamOpenAiCompatible(cfg, modelKey, messages, opts);
}

/**
 * Whether a model is stuck repeating itself at the end of what it has written: one character (or
 * whitespace) hundreds of times over, or the same passage (up to 2,500 characters) three times in a
 * row. 10 Dec: inkling's reasoning ran to 67,000 characters ending in "xxxx…", to 373,000 of spaces,
 * and round "OK, I'll stop. …" until it hit the token limit, 10 to 15 minutes each time.
 */
export function looping(s: string): boolean {
  const tail = s.slice(-8000);
  if (tail.length < 600) return false;
  if (/(.)\1{499}$/s.test(tail)) return true;
  const needle = tail.slice(-150);
  const at: number[] = [];
  for (let i = tail.length - 150; at.length < 3; ) {
    i = tail.lastIndexOf(needle, i - 1);
    if (i < 0) break;
    at.push(i);
  }
  if (at.length < 3) return false;
  const period = tail.length - 150 - at[0]!;
  return period > 0 && period <= 2500 && at[1] === at[0]! - period && at[2] === at[1]! - period;
}

/**
 * Non-streaming helper built on streamChat (titles, tests, Learning's JSON calls). With `stopOnLoop`,
 * a reply (or its reasoning) that gets stuck repeating itself is given up at once, with `looped` set,
 * rather than left to run to its token limit.
 */
export async function completeChat(
  cfg: ProviderConfig,
  modelKey: string,
  messages: ChatMessage[],
  opts: StreamOptions & { stopOnLoop?: boolean } = {},
): Promise<{ text: string; usage: Usage; reasoning: string; looped?: boolean }> {
  let text = "";
  // The model's thinking, kept apart (it isn't the answer): its length and end say why a reply came back empty.
  let reasoning = "";
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, stop.signal]) : stop.signal;
  let checkedAt = 0;
  try {
    for await (const ev of streamChat(cfg, modelKey, messages, { ...opts, signal })) {
      if (ev.type === "delta") text += ev.text;
      else if (ev.type === "reasoning") reasoning += ev.text;
      else if (ev.type === "done") return { text, usage: ev.usage, reasoning };
      // Looked at every 2,000 characters or so: cheap next to the model's own speed.
      const n = text.length + reasoning.length;
      if (opts.stopOnLoop && n - checkedAt >= 2000) {
        checkedAt = n;
        if (looping(reasoning) || looping(text)) {
          stop.abort();
          return { text, usage: estimateUsage(messages, reasoning + text), reasoning, looped: true };
        }
      }
    }
  } catch (e) {
    if (!stop.signal.aborted) throw e;
  }
  return { text, usage: estimateUsage(messages, text), reasoning };
}

/* ───────────── Embeddings ───────────── */

export interface EmbedResult {
  vectors: number[][];
  inputTokens: number;
}

/** Deterministic bag-of-words embedding for the demo provider (no GPU needed). */
export function mockEmbed(text: string, dims = 256): number[] {
  const v = new Array<number>(dims).fill(0);
  const words = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
  for (const w of words) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    v[(h >>> 0) % dims]! += 1;
  }
  const norm = Math.hypot(...v) || 1;
  return v.map((x) => x / norm);
}

/** Embed a batch of texts with an OpenAI-compatible /embeddings endpoint (Ollama, vLLM, TEI…). */
export async function embed(
  cfg: ProviderConfig,
  modelKey: string,
  inputs: string[],
  signal?: AbortSignal,
): Promise<EmbedResult> {
  if (inputs.length === 0) return { vectors: [], inputTokens: 0 };
  if (cfg.type === "mock") {
    return { vectors: inputs.map((t) => mockEmbed(t)), inputTokens: inputs.reduce((n, t) => n + estimateTokens(t), 0) };
  }
  const res = await fetchWithKeys(cfg, `${openAiBase(cfg)}/embeddings`, {
    method: "POST",
    headers: headers(cfg),
    signal,
    body: JSON.stringify({ model: modelKey, input: inputs }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new GatewayError(`Embedding provider returned ${res.status}: ${text.slice(0, 200)}`);
  }
  const json = (await res.json()) as { data?: { embedding: number[]; index?: number }[]; usage?: { prompt_tokens?: number } };
  const data = [...(json.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  if (data.length !== inputs.length) throw new GatewayError("Embedding provider returned the wrong number of vectors");
  return {
    vectors: data.map((d) => d.embedding),
    inputTokens: json.usage?.prompt_tokens ?? inputs.reduce((n, t) => n + estimateTokens(t), 0),
  };
}

export async function listModels(cfg: ProviderConfig, signal?: AbortSignal): Promise<string[]> {
  if (cfg.type === "mock") return ["aatmiq-demo", "aatmiq-embed"];
  if (cfg.type === "ollama" && cfg.baseUrl) {
    const res = await fetchWithKeys(cfg, `${trimSlash(cfg.baseUrl).replace(/\/v1$/, "")}/api/tags`, { signal });
    if (!res.ok) throw new GatewayError(`Ollama returned ${res.status}`);
    const json = (await res.json()) as { models?: { name: string }[] };
    return (json.models ?? []).map((m) => m.name);
  }
  const res = await fetchWithKeys(cfg, `${openAiBase(cfg)}/models`, { headers: headers(cfg), signal });
  if (!res.ok) throw new GatewayError(`Provider returned ${res.status}`);
  const json = (await res.json()) as { data?: { id: string }[] };
  return (json.data ?? []).map((m) => m.id);
}

/** What a model can do, when the provider says (Ollama's /api/show). Empty when unknown. */
export async function modelInfo(cfg: ProviderConfig, key: string, signal?: AbortSignal): Promise<{ vision?: boolean; contextLength?: number; thinking?: boolean }> {
  if (cfg.type !== "ollama" || !cfg.baseUrl) return {};
  try {
    const res = await fetchWithKeys(cfg, `${trimSlash(cfg.baseUrl).replace(/\/v1$/, "")}/api/show`, {
      method: "POST",
      headers: headers(cfg),
      body: JSON.stringify({ model: key }),
      signal: signal ?? AbortSignal.timeout(8000),
    });
    if (!res.ok) return {};
    const json = (await res.json()) as { capabilities?: string[]; model_info?: Record<string, unknown> };
    const trained = Object.entries(json.model_info ?? {}).find(([k]) => k.endsWith(".context_length"))?.[1];
    // What the server actually gives a request (OLLAMA_CONTEXT_LENGTH), when the model is loaded;
    // the model may have been trained for much more.
    const ps = await fetchWithKeys(cfg, `${trimSlash(cfg.baseUrl).replace(/\/v1$/, "")}/api/ps`, { headers: headers(cfg), signal: signal ?? AbortSignal.timeout(8000) })
      .then((r) => (r.ok ? (r.json() as Promise<{ models?: { name?: string; model?: string; context_length?: number }[] }>) : null))
      .catch(() => null);
    const served = ps?.models?.find((m) => m.name === key || m.model === key)?.context_length;
    const ctx = typeof served === "number" && served > 0 ? (typeof trained === "number" && trained > 0 ? Math.min(served, trained) : served) : trained;
    return {
      ...(Array.isArray(json.capabilities) ? { vision: json.capabilities.includes("vision"), thinking: json.capabilities.includes("thinking") } : {}),
      ...(typeof ctx === "number" && ctx > 0 ? { contextLength: ctx } : {}),
    };
  } catch {
    return {};
  }
}

export async function testProvider(cfg: ProviderConfig): Promise<ProviderTestResult> {
  const started = Date.now();
  try {
    const models = await listModels(cfg, AbortSignal.timeout(8000));
    return { ok: true, latencyMs: Date.now() - started, models };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      models: [],
      error: e instanceof Error ? e.message : String(e),
    };
  }
}
