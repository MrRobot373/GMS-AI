/**
 * Aatmiq plugin for the Work AI engine runtime (mounted by the task patch).
 *
 *  - tools/pre-execute: asks for approval before risky actions (policy.mjs)
 *  - tools/execute:     fixes common argument slips before the tool checks them (tooling.mjs), and finds
 *                       where an edit's old_string really is when it is off by spacing or a line (editfix.mjs)
 *  - tools/post-execute: reminds the agent to keep its plan current
 *  - approval/request:  the answerer: the question goes to Aatmiq, where a person approves or rejects it
 *  - web search:        a "aatmiq" provider that searches through Aatmiq (self-hosted SearXNG)
 *  - web_fetch:         a page's main text, read by Aatmiq (public addresses only), in parts
 *  - web_image:         a checked picture from the web, saved in the task's folder
 *  - browser_* tools:   a browser run by Aatmiq for pages that need JavaScript, clicks or forms
 *  - documents_* tools: search, read and save the organization's documents in Aatmiq
 *  - calculators_* tools: search and run tested engineering formulas
 *  - question:          asks the person, on the same question card as Agent AI's
 *
 * Everything talks to Aatmiq's internal API with the per-task token from $AATMIQ_TOKEN.
 * Failures fail closed: an unanswerable approval is "unavailable", which the Work AI engine treats as a denial.
 */
import { readFile, realpath, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { browserTools } from "./browser.mjs";
import { questionTools } from "./question.mjs";
import { recallTools } from "./recall.mjs";
import { calculatorTools } from "./calculators.mjs";
import { documentTools } from "./documents.mjs";
import { editHint, repairEdit } from "./editfix.mjs";
import { checkPlace, classifyRisk, reviewDenial, withoutOwnDeletes } from "./policy.mjs";
import { cleanArgs, planReminder } from "./tooling.mjs";
import { SEARCH_CITE_LINE, SEARCH_READ_LINE, WEB_GUIDANCE, imageTools, webTools } from "./web.mjs";

/**
 * The Work AI engine's defineTool, from the runtime's own install (this file is loaded from Aatmiq's folder, so
 * resolve it next to the runtime that's running it). Null if it can't be found: no browser tools.
 */
async function loadDefineTool() {
  try {
    const req = createRequire(process.argv[1] ?? import.meta.url);
    return (await import(pathToFileURL(req.resolve("@deepseek-ai/dsh-tools")).href)).defineTool;
  } catch {
    return null;
  }
}
const defineTool = await loadDefineTool();

export const name = "aatmiq";
export const inject = ["tools", "approval", "web", "systemPrompt"];

const POLL_SECONDS = 25;
const SANDBOX_MODE = process.env.DSH_PERMISSION_MODE || "workspace-write";

function client(config) {
  const token = process.env.AATMIQ_TOKEN ?? "";
  const base = String(config.controlUrl).replace(/\/$/, "");
  return async (path, init = {}) => {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Aatmiq answered ${res.status}`);
    return body;
  };
}

/** A task file's text, for an edit: only inside the working folder, and only a text file of a sane size. */
async function taskFileText(path) {
  if (typeof path !== "string" || !path) return null;
  try {
    const root = await realpath(process.cwd());
    const real = await realpath(resolve(root, path));
    if (real !== root && !real.startsWith(root + sep)) return null;
    const info = await stat(real);
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return null;
    const buf = await readFile(real);
    return buf.includes(0) ? null : buf.toString("utf8");
  } catch {
    return null;
  }
}

/** An edit whose old_string is off by spacing or a line: aimed at the file's own text instead. */
async function repairedEdit(args) {
  if (args?.replace_all === true || typeof args?.old_string !== "string" || typeof args?.new_string !== "string") return args;
  const text = await taskFileText(args.file_path);
  const fix = text === null ? null : repairEdit(text, args.old_string, args.new_string);
  return fix ? { ...args, old_string: fix.oldString, new_string: fix.newString } : args;
}

/** When this task started (the plugin loads with the task): files made since then are the task's own. */
const STARTED = Date.now();

export function apply(ctx, config) {
  const call = client(config);
  const policy = { approvals: config.approvals ?? "risky", askForNetwork: !!config.askForNetwork, connectors: config.connectors ?? [] };

  // 1. Policy: decide which calls need a person. It judges the call as it will run, after the
  //    cleanup below (a command recovered from a garbled argument name is checked too).
  ctx.on("tools/pre-execute", async (exec, next) => {
    const decision = await next();
    if (decision.kind !== "allow") return decision;
    const args = cleanArgs(exec.name, exec.arguments, SANDBOX_MODE);
    // Where it goes first: Aatmiq's own data never, anywhere else outside the task's folders after a person says yes
    // (whatever the approval mode: where commands can't be confined, nothing else keeps a task in its folder).
    const place = checkPlace({ name: exec.name, args }, config.confine);
    if (place?.deny) return { kind: "deny", reason: place.deny };
    let reason = place?.ask ?? classifyRisk({ name: exec.name, args }, policy);
    // Deleting what this task itself made a moment ago (a scratch file, its screenshots) needs no one: the rest of
    // the command is still judged as usual.
    if (reason === "Deletes files" && typeof args?.command === "string") {
      const rest = withoutOwnDeletes(args.command, config.confine, STARTED);
      if (rest !== null) reason = rest ? classifyRisk({ name: exec.name, args: { ...args, command: rest } }, policy) : null;
    }
    if (!reason) return decision;
    // A reviewer never waits for a person: what would need approval is refused, with the reason.
    return config.review ? { kind: "deny", reason: reviewDenial(reason) } : { kind: "ask", reason };
  });

  // 2. Arguments: models add `sandbox_permissions` to every call (often with made-up values),
  //    misname todo fields, leave out display-only labels and leak chat-template markers. Fix
  //    what's unambiguous; the tool still checks the result.
  ctx.on("tools/execute", async (exec, next) => {
    let args = cleanArgs(exec.name, exec.arguments, SANDBOX_MODE);
    if (exec.name === "edit") args = await repairedEdit(args);
    if (args !== exec.arguments) exec.arguments = Object.freeze(args);
    return next();
  });

  // 3. Plan: after a few steps without a todo_write, remind the agent (in the tool result) to
  //    update it, so the progress people see stays true. Kept per agent and per turn.
  const editMisses = new Map();
  const plans = new WeakMap();
  const planOf = (agent) => {
    const key = agent ?? ctx;
    if (!plans.has(key)) plans.set(key, { turn: null, todos: null, since: 0, due: null });
    return plans.get(key);
  };
  ctx.on("agent/pre-step", (step, next) => {
    const p = planOf(step.agent);
    if (p.turn !== step.turn) Object.assign(p, { turn: step.turn, todos: null, since: 0, due: null });
    return next();
  });
  ctx.on("tools/post-execute", async (exec, result, next) => {
    let decision = await next();
    // Edits in a row that did not match, per file: the model's memory of the file is stale.
    if (exec.name === "edit") {
      const key = String(exec.arguments?.file_path ?? "");
      editMisses.set(key, result.isError && /old_string was not found/.test((result.content ?? []).map((b) => b.text ?? "").join("")) ? (editMisses.get(key) ?? 0) + 1 : 0);
    }
    // A failed edit says where the text really is (or that nothing needs changing), so the retry works.
    if (exec.name === "edit" && result.isError && decision.kind === "accept") {
      const error = (result.content ?? []).map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
      const a = exec.arguments ?? {};
      const text = /old_string was not found/.test(error) ? await taskFileText(a.file_path) : "";
      const hint = text === null ? null : editHint(error, text, String(a.old_string ?? ""), String(a.new_string ?? ""), String(a.file_path ?? ""), editMisses.get(String(a.file_path ?? "")) ?? 1);
      if (hint) return { kind: "block", feedback: [...(result.content ?? []), { type: "text", text: hint }] };
    }
    // Search results end with "cite the URLs above"; a snippet isn't a source, the page is.
    if (exec.name === "web_search" && !result.isError && decision.kind === "accept" && !Object.hasOwn(decision, "value")) {
      const blocks = decision.content ?? result.content ?? [];
      if (blocks.some((b) => b.type === "text" && b.text?.includes(SEARCH_CITE_LINE)))
        decision = { ...decision, content: blocks.map((b) => (b.type === "text" && b.text ? { ...b, text: b.text.replace(SEARCH_CITE_LINE, SEARCH_READ_LINE) } : b)) };
    }
    const p = planOf(exec.agent);
    if (exec.name === "todo_write") {
      if (!result.isError) Object.assign(p, { todos: exec.arguments?.todos ?? null, since: 0, due: null });
      return decision;
    }
    if (!p.todos) return decision;
    p.since += 1;
    p.due = planReminder(p.todos, p.since) ?? p.due;
    if (!p.due || result.isError || decision.kind !== "accept" || Object.hasOwn(decision, "value")) return decision;
    const content = [...(decision.content ?? result.content ?? []), { type: "text", text: p.due }];
    p.due = null;
    return { ...decision, content };
  });

  // 4. Answerer: ask the person in Aatmiq and wait for the decision.
  ctx.on("approval/request", async (req) => {
    try {
      const { id } = await call("/approvals", {
        method: "POST",
        body: JSON.stringify({ callId: req.callId ?? null, toolName: req.toolName, reason: req.reason ?? null }),
        signal: req.signal,
      });
      for (;;) {
        if (req.signal?.aborted) return "cancelled";
        const r = await call(`/approvals/${encodeURIComponent(id)}?wait=${POLL_SECONDS}`, { signal: req.signal });
        if (r.status === "approved") return "allowed-once";
        if (r.status === "rejected") return "rejected";
        if (r.status === "expired") return "unavailable";
      }
    } catch (e) {
      if (req.signal?.aborted) return "cancelled";
      return "unavailable";
    }
  });

  // 5. The browser, run by Aatmiq.
  if (config.browser && defineTool) {
    const browser = (body, signal) => call("/browser", { method: "POST", body: JSON.stringify(body), signal });
    for (const t of browserTools(defineTool, browser)) ctx.tools.register(t);
  }

  // 6. The organization's documents in Aatmiq.
  if (config.documents !== false && defineTool) for (const t of documentTools(defineTool, call)) ctx.tools.register(t);

  // 6a. The task's own record, word for word (older steps are condensed; nothing is lost).
  if (defineTool) for (const t of recallTools(defineTool, call)) ctx.tools.register(t);

  // 6a2. Asking the person (a reviewer gets "choose yourself" back).
  if (defineTool) for (const t of questionTools(defineTool, call, { review: !!config.review })) ctx.tools.register(t);

  // 6b. Tested calculators, when this person may use them.
  if (config.calculators && defineTool) for (const t of calculatorTools(defineTool, call)) ctx.tools.register(t);

  // 7. Web pages, read by Aatmiq (public addresses only), and what the agent is told about them.
  if (defineTool) {
    for (const t of webTools(defineTool, call)) ctx.tools.register(t);
    if (config.webImages) for (const t of imageTools(defineTool, call)) ctx.tools.register(t);
    ctx.systemPrompt.section({
      name: "tool:web_fetch",
      order: ctx.systemPrompt.getSectionOrder("TOOL_WEB_FETCH"),
      text: ({ scope }) => (ctx.tools.get("web_fetch", scope) === undefined ? "" : WEB_GUIDANCE),
    });
  }

  // 8. Private web search through Aatmiq.
  ctx.effect(() => ctx.web.registerSearchProvider({
    id: "aatmiq",
    available: () => !!config.webSearch,
    async search(request, signal) {
      const r = await call("/search", { method: "POST", body: JSON.stringify({ query: request.query, maxResults: request.maxResults ?? 8 }), signal });
      return { ...(r.content ? { content: r.content } : {}), sources: r.sources ?? [], truncated: !!r.truncated };
    },
  }));
}
