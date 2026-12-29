/**
 * The internal API a Work AI runtime calls back into, authenticated by its per-task token.
 *
 *   POST /api/internal/work/llm/v1/chat/completions   OpenAI-compatible model gateway (quota, metering, live text)
 *   POST /api/internal/work/approvals                  ask a person before a risky action
 *   GET  /api/internal/work/approvals/:id?wait=25      long-poll for the decision
 *   POST /api/internal/work/search                     web search, the same provider as chat
 *   POST /api/internal/work/fetch                      a public page's (or PDF's) main text, in parts (web_fetch)
 *   POST /api/internal/work/documents/search           the organization's documents (keyword + meaning search)
 *   GET  /api/internal/work/documents/:id?offset=      one document's text, in parts
 *   POST /api/internal/work/documents/save             a file from the task's folder into the person's documents
 *   POST /api/internal/work/browser                    the agent's browser
 *   POST /api/internal/work/calculators/search         tested calculators that match a question
 *   POST /api/internal/work/calculators/run            run one by id; the number comes from the calculator code
 *   POST /api/internal/work/recall                     search this task's own full record, word for word (task_recall)
 */
import { fileProblem } from "../services/file-check";
import { ensureSpace } from "../services/storage-usage";
import { contextRequest } from "../services/model-context";
import { and, document, eq, sql, usageEvent, user, workApproval, workspaceMember, workTask } from "@aatmiq/db";
import { estimateUsage, fetchWithKeys, openAiBase, thinkingParams } from "@aatmiq/model-gateway";
import { estimateTokens, isOrgAdmin } from "@aatmiq/shared";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { audit, parse, type AppContext } from "../context";
import { randomToken } from "../crypto";
import { badRequest, HttpError, notFound } from "../errors";
import { documentText, retrieve } from "../services/documents";
import { isSupported, SUPPORTED_HINT } from "../services/extract";
import { MAX_UPLOAD_BYTES, tooLargeMessage } from "./documents";
import { safePath } from "./work";
import { resolveModel } from "../services/models";
import { quotaFor, quotaMessage } from "../services/quota";
import { getWorkSettings, withoutJunk } from "../services/work";
import { BrowserError } from "../services/browser";
import { dispatchCalculatorTool, saveChatCalculation } from "../services/calc-tool";
import { getGemSettings, workWebSearchDeps } from "../services/gem";
import { pictureDeps } from "../services/pictures";
import { asJpeg, findPicture, readPicture, saveInFolder } from "../services/web-images";
import { fetchPage, PageRefused, webSearch, WebSearchError, webSearchReady } from "../services/web-search";
import { upstreamProxyFromEnv } from "../services/egress";
import { RECALL_KINDS, recall } from "../services/work-recall";
import { dropImages, hasImages, IMAGE_LOAD_FAILED, normalizeImages } from "../services/model-images";

const BASE = "/api/internal/work";
/** Statuses worth retrying: the server is busy or briefly broken, not refusing the request. */
const TRANSIENT = new Set([408, 425, 500, 502, 503, 504, 529]);
const RETRY_DELAYS_MS = [1500, 4000, 8000];
/** How long a model server may take to start answering, and to go quiet mid-answer. */
const FIRST_BYTE_MS = 150_000;
const STALL_MS = 150_000;
/** A reply with no text and no tool call (nothing, or only thinking) is asked for again this many times. */
const EMPTY_RETRIES = 2;
const internal = { config: { rateLimit: false } } as const;
/** documents_read gives a document in parts this long (about 3,000 tokens). */
const READ_CHARS = 12_000;
/** A search passage the agent sees (chunks are about 1,000 characters). */
const PASSAGE_CHARS = 1_500;

/** Content types for documents the agent saves (they're always downloaded, never shown inline). */
const MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp",
  csv: "text/csv", md: "text/markdown", json: "application/json",
};
const mimeOf = (name: string) => MIME[name.split(".").pop()!.toLowerCase()] ?? "text/plain";

/** OpenAI-style error body, so the runtime reports a readable message. */
function llmError(reply: FastifyReply, status: number, message: string, type = "aatmiq_error") {
  return reply.status(status).send({ error: { message, type } });
}


/** What an image in a request counts as (about 1,500 tokens). */
const IMAGE_PLACEHOLDER = "x".repeat(6000);

/** The least room a reply needs; a request that leaves less is over the window. */
const MIN_REPLY_TOKENS = 256;

/**
 * Fit one request into the model's window. A prompt bigger than the window is cut silently by
 * Ollama (the agent then loses its own task); answering in the words the runtime recognizes as an
 * overflow makes it condense older steps and try again. A reply cap that would run past the window
 * is lowered to what is left.
 */
export function fitWindow(
  body: { messages?: unknown; tools?: unknown; max_tokens?: unknown; max_completion_tokens?: unknown },
  window: number | null,
): { overflow: string } | { cap?: { field: "max_tokens" | "max_completion_tokens"; tokens: number } } {
  if (!window || window <= 0) return {};
  // An image counts as what a vision model spends on it (about 1,500 tokens), not as the length of its base64 text.
  const text = JSON.stringify(body.messages ?? [], (_k, v) => (typeof v === "string" && v.startsWith("data:image/") ? IMAGE_PLACEHOLDER : v));
  const input = estimateTokens(text) + (body.tools ? estimateTokens(JSON.stringify(body.tools)) : 0);
  if (input > window - MIN_REPLY_TOKENS) return { overflow: `Input length (${input}) exceeds model's maximum context length (${window}).` };
  const field = typeof body.max_completion_tokens === "number" ? "max_completion_tokens" : typeof body.max_tokens === "number" ? "max_tokens" : null;
  if (!field) return {};
  const asked = body[field] as number;
  return input + asked > window ? { cap: { field, tokens: window - input } } : {};
}

type OpenAiChunk = {
  choices?: { delta?: { content?: string | null; reasoning?: string | null; reasoning_content?: string | null; tool_calls?: unknown[] }; finish_reason?: string | null }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
};

export async function workInternalRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, box, work } = ctx;

  const taskOf = (req: FastifyRequest) => {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
    const t = token ? work.fromToken(token) : null;
    if (!t) throw new HttpError(401, "This task isn't running.", "unauthorized");
    return t;
  };

  app.post(`${BASE}/llm/v1/chat/completions`, { ...internal, bodyLimit: 64 * 1024 * 1024 }, async (req, reply) => {
    const t = taskOf(req);
    const refuse = (status: number, message: string) => {
      work.reportError(t.taskId, message);
      return llmError(reply, status, message);
    };
    if (!(await ctx.license.hasSection("work"))) return refuse(403, "Work AI isn't included in your organization's license.");
    const [task] = await db
      .select({ modelId: workTask.modelId, codeWorkspaceId: workTask.codeWorkspaceId, routing: workTask.routing, projectId: workTask.projectId, parentId: workTask.parentId })
      .from(workTask)
      .where(eq(workTask.id, t.taskId));
    // The project the task works in (a helper task works in its parent's): its own budget applies and its usage is counted.
    const projectId = task?.projectId ?? (task?.parentId ? ((await db.select({ p: workTask.projectId }).from(workTask).where(eq(workTask.id, task.parentId)))[0]?.p ?? null) : null);
    let resolved: Awaited<ReturnType<typeof resolveModel>>;
    try {
      resolved = await resolveModel(db, box, t.workspaceId, task?.codeWorkspaceId ? "code" : "work", task?.modelId, t.userId);
    } catch (e) {
      return refuse(400, e instanceof Error ? e.message : "No model is available.");
    }
    const { model: m, provider } = resolved;
    // The workspace pays for its own models; a group pays for a model only it gives.
    const { status: quota, groupId } = await quotaFor(db, t.workspaceId, t.userId, m, projectId);
    if (!quota.result.allowed)
      return refuse(402, quota.scope.kind === "project" ? quotaMessage(quota) : quota.scope.kind === "group" ? `You've used your share of the ${quota.scope.name} group's tokens for this period. Ask your admin for more.` : "You've used your token allowance for this period. Ask your admin for more tokens.");
    const body = (req.body ?? {}) as Record<string, unknown> & { messages?: unknown[]; stream?: boolean };
    const inputGuess = estimateTokens(JSON.stringify(body.messages ?? [], (_k, v) => (typeof v === "string" && v.startsWith("data:image/") ? IMAGE_PLACEHOLDER : v)));
    const fit = fitWindow(body, m.contextLength);
    // Not an error for the person: the runtime condenses older steps and asks again.
    if ("overflow" in fit) return llmError(reply, 400, fit.overflow, "context_length_exceeded");
    if (fit.cap) body[fit.cap.field] = fit.cap.tokens;
    // Models that can switch thinking: on only when Auto judged the task hard.
    const thinking = thinkingParams(provider, m.thinkingSwitch ? (task?.routing?.thinking ?? false) : undefined);
    const started = Date.now();

    const meter = async (usage: { inputTokens: number; outputTokens: number; estimated: boolean }, status: "ok" | "error" | "aborted") => {
      await db.insert(usageEvent).values({
        workspaceId: t.workspaceId,
        userId: t.userId,
        modelId: m.id,
        groupId,
        projectId,
        section: "work",
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        estimated: usage.estimated,
        latencyMs: Date.now() - started,
        status,
      });
      await db
        .update(workTask)
        .set({
          inputTokens: sql`${workTask.inputTokens} + ${usage.inputTokens}`,
          outputTokens: sql`${workTask.outputTokens} + ${usage.outputTokens}`,
        })
        .where(eq(workTask.id, t.taskId));
    };

    // The demo model can't use tools: it explains that and finishes the turn.
    if (provider.type === "mock") {
      const text =
        "I'm the built-in demo model, so I can't run commands, edit files or use tools. Ask your admin to connect a real model (for example through Ollama or vLLM) and enable it for Work AI.";
      const usage = { ...estimateUsage([], text), inputTokens: inputGuess };
      await meter(usage, "ok");
      work.pulse(t.taskId, "delta", { text });
      const id = `chatcmpl-demo-${Date.now()}`;
      const usageJson = { prompt_tokens: usage.inputTokens, completion_tokens: usage.outputTokens, total_tokens: usage.inputTokens + usage.outputTokens };
      if (!body.stream) {
        return reply.send({ id, object: "chat.completion", model: m.id, choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: "stop" }], usage: usageJson });
      }
      reply.hijack();
      reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      const chunk = (o: unknown) => reply.raw.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: m.id, ...(o as object) })}\n\n`);
      chunk({ choices: [{ index: 0, delta: { role: "assistant", content: text } }] });
      chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      chunk({ choices: [], usage: usageJson });
      reply.raw.end("data: [DONE]\n\n");
      return;
    }

    const abort = new AbortController();
    /** One request to the model server, with calm retries while it's busy or briefly failing. */
    const connect = async (): Promise<{ upstream: Response | null; networkError: string }> => {
      let upstream: Response | null = null;
      let networkError = "";
      // Busy or briefly failing model servers ("temporarily overloaded") get a few calm retries here,
      // before the runtime ever sees an error.
      for (let attempt = 0; attempt < RETRY_DELAYS_MS.length + 1; attempt++) {
        try {
          // fetchWithKeys moves to the provider's next API key when one hits its limit.
          // A server that hasn't started answering after a while is stuck in a queue: try again.
          const attemptAbort = new AbortController();
          const slow = setTimeout(() => attemptAbort.abort(new Error("no answer in time")), FIRST_BYTE_MS);
          try {
            upstream = await fetchWithKeys(provider, `${openAiBase(provider)}/chat/completions`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              // num_ctx asks Ollama (through LiteLLM) for this model's window. The server default is 16K,
              // which fills up on a normal Work AI turn and the reply stops mid-sentence.
              body: JSON.stringify({ ...body, model: m.modelKey, ...contextRequest(provider, m.contextLength, ctx.cfg.ollamaContextHosts), ...(body.stream ? { stream_options: { include_usage: true } } : {}), ...thinking }),
              signal: AbortSignal.any([abort.signal, attemptAbort.signal]),
            });
          } finally {
            clearTimeout(slow);
          }
          if (!TRANSIENT.has(upstream.status) || attempt === RETRY_DELAYS_MS.length) break;
          const after = Number(upstream.headers.get("retry-after"));
          await upstream.body?.cancel().catch(() => undefined);
          await new Promise((r) => setTimeout(r, Number.isFinite(after) && after > 0 && after <= 10 ? after * 1000 : RETRY_DELAYS_MS[attempt]));
        } catch (e) {
          networkError = e instanceof Error ? e.message : "network error";
          upstream = null;
          if (abort.signal.aborted || attempt === RETRY_DELAYS_MS.length) break;
          await new Promise((r) => setTimeout(r, RETRY_DELAYS_MS[attempt]));
        }
      }
      return { upstream, networkError };
    };
    // Pictures in formats a model server may not read (Work AI sends charts as WebP) go as PNG.
    await normalizeImages(body.messages);
    const first = await connect();
    let upstream = first.upstream;
    if (!upstream) return refuse(502, `The model server couldn't be reached (${first.networkError}).`);
    if (!upstream.ok && upstream.status === 400 && hasImages(body.messages)) {
      // A picture the server still can't load: once more without the pictures, so the agent carries on.
      const detail = await upstream.text().catch(() => "");
      if (IMAGE_LOAD_FAILED.test(detail)) {
        dropImages(body.messages);
        const retry = await connect();
        if (!retry.upstream) return refuse(502, `The model server couldn't be reached (${retry.networkError}).`);
        upstream = retry.upstream;
      } else upstream = new Response(detail, { status: upstream.status });
    }
    if (!upstream.ok || !upstream.body) {
      const detail = (await upstream.text().catch(() => "")).slice(0, 300);
      await meter({ inputTokens: 0, outputTokens: 0, estimated: true }, "error");
      return refuse(upstream.status >= 400 ? upstream.status : 502, `The model server answered ${upstream.status}${detail ? `: ${detail}` : ""}`);
    }
    /** Another request after an empty reply; null when that one can't be used (the empty reply then stands). */
    const again = async () => {
      const next = await connect();
      if (next.upstream?.ok && next.upstream.body) return next.upstream;
      await next.upstream?.body?.cancel().catch(() => undefined);
      return null;
    };

    work.clearError(t.taskId);
    if (!body.stream) {
      type Completion = { choices?: { message?: { content?: string | null; tool_calls?: unknown[] } }[]; usage?: OpenAiChunk["usage"] };
      let json = (await upstream.json()) as Completion;
      // Models sometimes send back nothing at all (no text, no tool call); ask again before the runtime
      // takes that as a finished turn.
      for (let empty = 0; empty < EMPTY_RETRIES; empty++) {
        const msg0 = json.choices?.[0]?.message;
        if (msg0?.content?.trim() || msg0?.tool_calls?.length) break;
        await meter(json.usage?.prompt_tokens != null ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens ?? 0, estimated: false } : { inputTokens: inputGuess, outputTokens: 0, estimated: true }, "ok");
        const next = await again();
        if (!next) break;
        json = (await next.json()) as Completion;
      }
      const text = json.choices?.[0]?.message?.content ?? "";
      if (text) work.pulse(t.taskId, "delta", { text });
      work.noteContext(t.taskId, json.usage?.prompt_tokens ?? inputGuess, m.contextLength ?? 32_768);
      await meter(
        json.usage?.prompt_tokens != null
          ? { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens ?? 0, estimated: false }
          : { inputTokens: inputGuess, outputTokens: estimateTokens(text), estimated: true },
        "ok",
      );
      return reply.send(json);
    }

    // Stream through unchanged; read along for the text (shown live) and usage (metered). The stream
    // is held back until a real answer starts (text or a tool call; thinking is still shown live): a
    // reply that ends with nothing is asked for again instead of reaching the runtime as a finished turn.
    reply.hijack();
    const res = reply.raw;
    let finished = false;
    res.on("close", () => {
      if (!finished) abort.abort();
    });
    let headWritten = false;
    const writeHead = (from: Response) => {
      if (headWritten) return;
      headWritten = true;
      res.writeHead(200, { "content-type": from.headers.get("content-type") ?? "text/event-stream", "cache-control": "no-cache" });
    };
    let output = "";
    let usage: { inputTokens: number; outputTokens: number; estimated: boolean } | null = null;
    let status: "ok" | "error" | "aborted" = "ok";
    for (let empty = 0; ; empty++) {
      const decoder = new TextDecoder();
      let buf = "";
      let something = false;
      let held: Uint8Array[] = [];
      output = "";
      usage = null;
      const readLine = (line: string) => {
        if (!line.startsWith("data:")) return;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") return;
        try {
          const json = JSON.parse(data) as OpenAiChunk;
          const delta = json.choices?.[0]?.delta;
          const text = delta?.content;
          if (text) {
            output += text;
            const real = withoutJunk(text);
            if (real.trim()) something = true;
            if (real) work.pulse(t.taskId, "delta", { text: real });
          }
          // Reasoning models (gpt-oss, deepseek, qwen3…) think before answering; show that live too.
          // Thinking alone isn't an answer: a reply that only thinks is asked for again.
          const thinking = delta?.reasoning ?? delta?.reasoning_content;
          if (thinking) work.pulse(t.taskId, "reasoning", { text: thinking });
          if (delta?.tool_calls?.length) something = true;
          if (json.usage && typeof json.usage.prompt_tokens === "number") {
            usage = { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens ?? 0, estimated: false };
          }
        } catch {
          /* not JSON: passed through anyway */
        }
      };
      const flush = () => {
        writeHead(upstream!);
        for (const h of held) res.write(h);
        held = [];
      };
      // A stream that goes quiet for too long is cut, so the runtime retries instead of waiting forever.
      let stall = setTimeout(() => abort.abort(), STALL_MS);
      try {
        for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
          clearTimeout(stall);
          stall = setTimeout(() => abort.abort(), STALL_MS);
          if (something) res.write(chunk);
          else held.push(chunk);
          buf += decoder.decode(chunk, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            readLine(buf.slice(0, nl).trim());
            buf = buf.slice(nl + 1);
          }
          if (something && held.length) flush();
        }
        readLine(buf.trim());
      } catch {
        status = abort.signal.aborted ? "aborted" : "error";
      }
      clearTimeout(stall);
      if (!something && status === "ok" && empty < EMPTY_RETRIES) {
        const next = await again();
        if (next) {
          await meter(usage ?? { inputTokens: inputGuess, outputTokens: 0, estimated: true }, "ok");
          upstream = next;
          continue;
        }
      }
      // Still nothing but broken-down tokens after asking again: the runtime gets an empty reply (which
      // it handles) instead of tens of thousands of them in its history.
      if (!something && !headWritten && withoutJunk(output) !== output) {
        writeHead(upstream);
        const id = `chatcmpl-empty-${Date.now()}`;
        res.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", model: m.modelKey, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.write("data: [DONE]\n\n");
        held = [];
        break;
      }
      if (held.length || !headWritten) flush();
      break;
    }
    finished = true;
    res.end();
    // What this request put in the model's window: the server's count, or the estimate.
    const counted = usage as { inputTokens: number; estimated: boolean } | null;
    work.noteContext(t.taskId, counted && !counted.estimated ? counted.inputTokens : inputGuess, m.contextLength ?? 32_768);
    await meter(usage ?? { inputTokens: inputGuess, outputTokens: estimateTokens(output), estimated: true }, status);
  });

  const approvalSchema = z.object({
    callId: z.string().max(200).nullable().optional(),
    toolName: z.string().min(1).max(200),
    reason: z.string().max(500).nullable().optional(),
    /** What the call would do, for engines that ask before the call is on the timeline (Super AI, Agent AI). */
    detail: z.record(z.string(), z.unknown()).nullable().optional(),
  });
  app.post(`${BASE}/approvals`, internal, async (req) => {
    const t = taskOf(req);
    const b = parse(approvalSchema, req.body);
    const detail = b.detail && JSON.stringify(b.detail).length <= 20_000 ? b.detail : null;
    const a = await work.requestApproval(t.taskId, { callId: b.callId ?? null, toolName: b.toolName, reason: b.reason ?? null, detail });
    return { id: a.id };
  });

  app.get<{ Params: { id: string }; Querystring: { wait?: string } }>(`${BASE}/approvals/:id`, internal, async (req, reply) => {
    const t = taskOf(req);
    const wait = Math.max(0, Math.min(25, Number(req.query.wait ?? 0) || 0));
    const status = await work.waitForApproval(t.taskId, req.params.id, wait);
    if (!status) return reply.status(404).send({ error: "Approval not found" });
    if (status !== "approved") return { status };
    // A question's answers go back with it.
    const [a] = await db.select({ detail: workApproval.detail }).from(workApproval).where(eq(workApproval.id, req.params.id));
    const answers = (a?.detail as { answers?: unknown } | null)?.answers;
    return Array.isArray(answers) ? { status, answers } : { status };
  });

  const searchSchema = z.object({ query: z.string().trim().min(1).max(500), maxResults: z.number().int().min(1).max(20).default(8) });
  app.post(`${BASE}/search`, internal, async (req, reply) => {
    taskOf(req);
    const b = parse(searchSchema, req.body);
    const deps = await workWebSearchDeps(ctx);
    if (!webSearchReady(deps)) return reply.status(503).send({ error: "Web search isn't set up. An admin can choose a provider in Admin → Settings, the same one Chat uses, or add a SearXNG server in Admin → Work AI." });
    try {
      const results = await webSearch(deps, b.query, { max: b.maxResults });
      const sources = results.map((r) => ({ url: r.url, title: r.title, snippet: r.snippet }));
      const pages = results.filter((r) => r.content).map((r) => `${r.title}\n${r.url}\n${r.content}`);
      return { sources, ...(pages.length ? { content: pages.join("\n\n") } : {}), truncated: false };
    } catch (e) {
      const why = e instanceof WebSearchError ? e.message : e instanceof Error ? e.message : "unknown error";
      return reply.status(502).send({ error: `Web search failed: ${why}` });
    }
  });

  /* ───────────── Web pages (the agent's web_fetch) ───────────── */

  // ATMIQ reads the page, not the runtime: public addresses only (every redirect checked), size and
  // time capped, and a task container without internet gets none here either.
  const fetchSchema = z.object({ url: z.string().trim().min(1).max(4000), offset: z.number().int().min(0).max(10_000_000).default(0) });
  app.post(`${BASE}/fetch`, internal, async (req, reply) => {
    const t = taskOf(req);
    const b = parse(fetchSchema, req.body);
    if (!work.internetAllowed(t.taskId)) return reply.status(403).send({ error: "This task has no internet access (Admin → Work AI → Containers → Internet)." });
    // As the browser's egress proxy: hosts listed under *Internal sites it may open* are read
    // directly; public pages go through the corporate proxy (HTTPS_PROXY) when there is one.
    const { browserAllowedHosts } = await getWorkSettings(db);
    const deps = { provider: null, url: null, key: null, fetch: ctx.fetch, resolve: ctx.resolve, allowedHosts: browserAllowedHosts, proxy: upstreamProxyFromEnv() };
    try {
      return await fetchPage(deps, b.url, { offset: b.offset });
    } catch (e) {
      const late = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      // The agent reads this and says so, or tries another page.
      const why = late ? "the page didn't answer in 30 seconds" : e instanceof Error ? e.message.split("\n")[0] : "unknown error";
      if (!(e instanceof PageRefused) && !late) req.log.info({ err: why }, "web_fetch: page not read");
      return reply.status(422).send({ error: `${b.url} couldn't be read: ${why}.` });
    }
  });

  /* ───────────── Pictures (the agent's web_image) ───────────── */

  const imageSchema = z.object({ query: z.string().trim().min(1).max(200), shows: z.string().trim().max(500).default("") });
  app.post(`${BASE}/images`, internal, async (req, reply) => {
    const t = taskOf(req);
    const b = parse(imageSchema, req.body);
    if (!work.internetAllowed(t.taskId)) return reply.status(403).send({ error: "This task has no internet access (Admin → Work AI → Containers → Internet)." });
    const deps = await pictureDeps(ctx, { workspaceId: t.workspaceId, userId: t.userId }, "work");
    if (!deps) return reply.status(403).send({ error: "Pictures from the web are turned off (Admin → Settings → GEM AI)." });
    const shows = b.shows || b.query;
    let found: Awaited<ReturnType<typeof findPicture>>;
    try {
      found = await findPicture(deps, { query: b.query, shows, context: shows });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      req.log.info({ err: e instanceof Error ? e.message : String(e) }, "web_image: no picture");
      return reply.status(502).send({ error: "The picture search failed. Go on without this picture." });
    }
    if (!found) return { path: null };
    const { workdir, uid } = work.browserTarget(t.taskId);
    // JPEG: Word, PowerPoint and PDF libraries read it, and WebP they don't.
    const path = await saveInFolder(workdir, b.query, await asJpeg((await readPicture(db, ctx.storage, found.id))!), uid);
    const credit = [`Image: ${found.credit ?? found.site}`, found.licence, found.pageUrl].filter(Boolean).join(", ");
    return { path, width: found.width, height: found.height, caption: found.caption, credit };
  });

  /* ───────────── Documents (the agent's documents_* tools) ───────────── */

  const docSearchSchema = z.object({ query: z.string().trim().min(1).max(2000), limit: z.number().int().min(1).max(12).nullish() });
  app.post(`${BASE}/documents/search`, internal, async (req) => {
    const t = taskOf(req);
    const b = parse(docSearchSchema, req.body);
    // Only what the task's person may open: their own documents, workspace ones, their projects' sources.
    const r = await retrieve(db, box, { workspaceId: t.workspaceId, userId: t.userId, query: b.query, k: b.limit ?? 6 });
    if (r.embedTokens > 0)
      await db.insert(usageEvent).values({ workspaceId: t.workspaceId, userId: t.userId, modelId: r.embeddingModelId, section: "work", inputTokens: r.embedTokens, outputTokens: 0 });
    return {
      results: r.chunks.map((c) => ({ documentId: c.documentId, name: c.name, page: c.page, label: c.label ?? null, text: c.content.slice(0, PASSAGE_CHARS) })),
    };
  });

  app.get<{ Params: { id: string }; Querystring: { offset?: string } }>(`${BASE}/documents/:id`, internal, async (req) => {
    const t = taskOf(req);
    if (!/^[0-9a-f-]{36}$/i.test(req.params.id)) throw notFound("Document not found. Use a document_id from documents_search.");
    const d = await documentText(db, t.workspaceId, t.userId, req.params.id);
    if (!d) throw notFound("Document not found. Use a document_id from documents_search.");
    const offset = Math.max(0, Math.min(d.text.length, Number(req.query.offset ?? 0) || 0));
    const end = Math.min(d.text.length, offset + READ_CHARS);
    return { name: d.name, label: d.label, status: d.status, text: d.text.slice(offset, end), more: end < d.text.length, next: end, total: d.text.length };
  });

  const docSaveSchema = z.object({ path: z.string().trim().min(1).max(1000), name: z.string().trim().min(1).max(200).nullish() });
  app.post(`${BASE}/documents/save`, internal, async (req) => {
    const t = taskOf(req);
    const b = parse(docSaveSchema, req.body);
    const missing = notFound(`There's no file ${b.path} in the working folder.`);
    const full = await safePath(work.browserTarget(t.taskId).workdir, b.path).catch(() => {
      throw missing;
    });
    const s = await stat(full).catch(() => null);
    if (!s?.isFile()) throw missing;
    if (s.size > MAX_UPLOAD_BYTES) throw new HttpError(413, tooLargeMessage(), "too_large");
    if (s.size === 0) throw badRequest("The file is empty.");
    const file = basename(full);
    // A chosen name keeps the file's extension, so ATMIQ knows how to read it.
    let name = (b.name ?? file).replace(/[\\/]/g, "_").slice(0, 200);
    if (b.name && !isSupported(name)) name = `${name}.${file.split(".").pop()}`.slice(0, 200);
    if (!isSupported(name)) throw new HttpError(415, `This file type can't be a document. Documents can be ${SUPPORTED_HINT}.`, "unsupported");
    const data = await readFile(full);
    const bad = fileProblem(name, data);
    if (bad) throw new HttpError(415, bad, "bad_file");
    await ensureSpace(ctx, { userId: t.userId }, data.length);
    const storageKey = `${t.workspaceId}/${randomToken(18)}`;
    await ctx.storage.put(storageKey, data);
    const [doc] = await db
      .insert(document)
      .values({ workspaceId: t.workspaceId, ownerId: t.userId, name, mimeType: mimeOf(name), sizeBytes: data.length, storageKey, scope: "private" })
      .returning({ id: document.id });
    const [actor] = await db.select({ id: user.id, email: user.email }).from(user).where(eq(user.id, t.userId));
    await audit(ctx, { actor, action: "document.uploaded", workspaceId: t.workspaceId, targetType: "document", targetId: doc!.id, meta: { name, size: data.length, fromTask: t.taskId } });
    await ctx.jobs.document(doc!.id);
    return { documentId: doc!.id, name };
  });

  /* ───────────── Browser (the agent's browser_* tools) ───────────── */

  const browserSchema = z.discriminatedUnion("action", [
    z.object({ action: z.literal("open"), url: z.string().trim().min(1).max(4000) }),
    z.object({ action: z.literal("click"), ref: z.number().int().min(1), confirmSubmit: z.boolean().default(false) }),
    z.object({ action: z.literal("type"), ref: z.number().int().min(1), text: z.string().max(10_000), submit: z.boolean().default(false), confirmSubmit: z.boolean().default(false) }),
    z.object({ action: z.literal("select"), ref: z.number().int().min(1), option: z.string().max(500) }),
    z.object({ action: z.literal("back") }),
    z.object({ action: z.literal("read"), offset: z.number().int().min(0).default(0) }),
    z.object({ action: z.literal("screenshot"), fullPage: z.boolean().default(false) }),
    z.object({ action: z.literal("press"), key: z.string().trim().min(1).max(60), holdMs: z.number().int().min(0).max(5000).default(0) }),
    z.object({ action: z.literal("resize"), width: z.number().int().min(280).max(2560), height: z.number().int().min(280).max(2560) }),
    z.object({ action: z.literal("click_at"), x: z.number().min(0).max(4000), y: z.number().min(0).max(4000) }),
    z.object({ action: z.literal("eval"), expression: z.string().trim().min(1).max(4000) }),
    z.object({ action: z.literal("upload"), ref: z.number().int().min(1), files: z.array(z.string().trim().min(1).max(300)).min(1).max(10) }),
  ]);
  app.post(`${BASE}/browser`, internal, async (req, reply) => {
    const t = taskOf(req);
    const b = parse(browserSchema, req.body);
    const settings = await getWorkSettings(db);
    if (!settings.browser) return reply.status(403).send({ error: "The browser is turned off in this organization (Admin → Work AI)." });
    const br = ctx.browser;
    br.allowedHosts = settings.browserAllowedHosts;
    const target = async () => work.browserTarget(t.taskId);
    try {
      switch (b.action) {
        case "open":
          return await br.open(t.taskId, target, b.url);
        case "click":
          return await br.click(t.taskId, target, b.ref, b.confirmSubmit);
        case "type":
          return await br.type(t.taskId, target, b.ref, b.text, b.submit, b.confirmSubmit);
        case "select":
          return await br.select(t.taskId, target, b.ref, b.option);
        case "back":
          return await br.back(t.taskId, target);
        case "read":
          return await br.read(t.taskId, target, b.offset);
        case "screenshot":
          return await br.screenshot(t.taskId, target, b.fullPage);
        case "press":
          return await br.press(t.taskId, target, b.key, b.holdMs);
        case "resize":
          return await br.resize(t.taskId, target, b.width, b.height);
        case "click_at":
          return await br.clickAt(t.taskId, target, b.x, b.y);
        case "eval":
          return await br.evaluate(t.taskId, target, b.expression);
        case "upload":
          return await br.upload(t.taskId, target, b.ref, b.files);
      }
    } catch (e) {
      if (!(e instanceof BrowserError)) req.log.warn({ err: (e as Error).message }, "browser: unexpected failure");
      // The agent reads this and adjusts (a different element, confirm_submit, another page).
      return reply.status(422).send({ error: e instanceof BrowserError ? e.message : `The browser failed: ${(e as Error).message.split("\n")[0]}` });
    }
  });

  /* ───────────── The task's own record (task_recall) ───────────── */

  const recallSchema = z.object({
    query: z.string().max(300).optional(),
    kind: z.enum(RECALL_KINDS).optional(),
    sinceMinutes: z.number().int().min(1).max(525_600).optional(),
    beforeMinutes: z.number().int().min(1).max(525_600).optional(),
    seq: z.number().int().min(0).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(20).optional(),
  });
  app.post(`${BASE}/recall`, internal, async (req) => {
    const t = taskOf(req);
    return { text: await recall(db, t.taskId, parse(recallSchema, req.body)) };
  });

  /* ───────────── Calculators (calculators_search, calculators_run) ───────────── */

  const showBeta = async (t: ReturnType<typeof taskOf>) => {
    const g = await getGemSettings(db);
    if (!g.modules.calculators) throw new HttpError(403, "Calculators are turned off for this organization.", "module_off");
    const [u] = await db.select({ orgRole: user.orgRole }).from(user).where(eq(user.id, t.userId));
    if (u && isOrgAdmin(u.orgRole)) return g.betaCalculators;
    const [m] = await db
      .select({ sections: workspaceMember.sections })
      .from(workspaceMember)
      .where(and(eq(workspaceMember.workspaceId, t.workspaceId), eq(workspaceMember.userId, t.userId)));
    if (!m?.sections.includes("calculators")) throw new HttpError(403, "Calculators are not enabled for you.", "forbidden");
    return g.betaCalculators;
  };

  app.post(`${BASE}/calculators/search`, internal, async (req) => {
    const t = taskOf(req);
    const beta = await showBeta(t);
    const b = parse(z.object({ query: z.string().trim().min(1).max(500) }), req.body);
    return { text: dispatchCalculatorTool("calculators_search", { query: b.query }, beta).text };
  });

  app.post(`${BASE}/calculators/run`, internal, async (req) => {
    const t = taskOf(req);
    const beta = await showBeta(t);
    const b = parse(z.object({ calculatorId: z.string().trim().min(1).max(80), inputs: z.unknown() }), req.body);
    const out = dispatchCalculatorTool("calculators_run", { calculator_id: b.calculatorId, inputs_json: b.inputs }, beta);
    if (out.calculation) await saveChatCalculation(db, t.userId, t.workspaceId, out.calculation, "work").catch(() => undefined);
    return { text: out.text };
  });
}
