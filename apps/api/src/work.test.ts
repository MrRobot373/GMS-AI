/**
 * Work AI end to end through the API: a real Work AI engine runtime, a scripted OpenAI-compatible
 * model and a fake SearXNG, against the test database (TEST_DATABASE_URL).
 */
import { createCanvas } from "@napi-rs/canvas";
import { connector, connectorAccount, createDb, eq, model, organization, sql, user, workTask, type DB } from "@aatmiq/db";
import { APPROVAL_PRESETS } from "@aatmiq/shared";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app";
import { recall } from "./services/work-recall";
import type { Config } from "./config";

const url = process.env.TEST_DATABASE_URL;
const APP_URL = "http://localhost:3000";
const d = url ? describe : describe.skip;

let app: FastifyInstance;
let db: DB;
let close: () => Promise<void>;
let fake: Server;
let fakeUrl = "";
let apiUrl = "";
let workDir = "";
let storageDir = "";
const modelRequests: { role: string; content: unknown }[][] = [];
const mcpCalls: { name: string; arguments?: Record<string, unknown>; auth?: string }[] = [];
const oauth = { registered: [] as Record<string, unknown>[], authorize: [] as Record<string, string>[], grants: [] as string[], challenge: "", down: false };
let lastTools: string[] = [];
let busyRefused = false;
let emptySent = 0;
let reviewsSeen = 0;

/* ───────────── Fake model + SearXNG ───────────── */

const textOf = (c: unknown) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? "").join("") : "");

function sse(res: import("node:http").ServerResponse, chunks: unknown[]) {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end("data: [DONE]\n\n");
}

function fakeModel(body: { messages: { role: string; content: unknown }[]; tools?: { function: { name: string } }[] }, res: import("node:http").ServerResponse) {
  modelRequests.push(body.messages);
  // The project brain reading a finished task (services/brain-learn.ts): nothing worth keeping.
  if (textOf(body.messages[0]?.content).startsWith("You keep the shared brain")) {
    const quiet = [{ choices: [{ index: 0, delta: { content: '{"entries":[]}' } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } }];
    return sse(res, quiet);
  }
  lastTools = (body.tools ?? []).map((t) => t.function.name);
  const last = body.messages.at(-1)!;
  const usage = { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } };
  const say = (t: string) => sse(res, [{ choices: [{ index: 0, delta: { content: t } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, usage]);
  // A model server that sends back nothing in the middle of the work, every time it's asked.
  if (last.role === "tool" && textOf(last.content).includes("blank-after-step")) return sse(res, [{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, usage]);
  // A model whose generation breaks down into <unk> tokens, every time it's asked.
  if (last.role === "tool" && textOf(last.content).includes("junk-after-step"))
    return sse(res, [...Array.from({ length: 50 }, () => ({ choices: [{ index: 0, delta: { content: "<unk>".repeat(40) } }] })), { choices: [{ index: 0, delta: {}, finish_reason: "length" }] }, usage]);
  // The checklist planner and its review pass (services/work-spec.ts), then a reviewer (work-review.ts).
  const sys = textOf(body.messages.find((m) => m.role === "system")?.content);
  const lastUser = textOf(body.messages.findLast((m) => m.role === "user")?.content);
  if (sys.startsWith("You turn a request to build something")) {
    const items = lastUser.includes("MISSING-FILE")
      ? [{ requirement: "The tool is saved as tool.py", check: { kind: "path_exists", path: "tool.py" } }, { requirement: "A file notes.txt is there", check: { kind: "path_exists", path: "missing.txt" } }, { requirement: "It prints a greeting", check: { kind: "judged" } }]
      : [{ requirement: "The tool is saved as tool.py", check: { kind: "path_exists", path: "tool.py" } }, { requirement: "Running it prints a greeting", how: "Run python3 tool.py", check: { kind: "judged" } }, { requirement: "Running it twice gives the same output", check: { kind: "judged" } }];
    if (lastUser.includes("STAGES")) {
      const staged = Array.from({ length: 9 }, (_, i) => ({ requirement: i === 0 ? "The tool is saved as tool.py" : `Stage requirement ${i + 1}`, milestone: 1 + Math.floor(i / 3), check: i === 0 ? { kind: "path_exists", path: "tool.py" } : { kind: "judged" } }));
      return say(JSON.stringify({ build: true, milestones: [{ name: "Core" }, { name: "Features" }, { name: "Polish" }], items: staged }));
    }
    return say(JSON.stringify({ build: lastUser.includes("tool.py"), milestones: [], items }));
  }
  if (sys.includes("<<GEM:PICTURE_READ>>")) return say('{"picks": [1], "caption": "A motor cut open.", "alt": "A motor"}');
  if (sys.startsWith("You check an acceptance checklist")) return say('{"add": [], "remove": []}');
  const asking = textOf(body.messages.findLast((m) => m.role === "user" && !/^Current runtime context|^<system-reminder>|^# Environment/.test(textOf(m.content).trim()))?.content);
  if (asking.includes("You are an independent reviewer")) {
    const stepsDone = body.messages.slice(body.messages.findLastIndex((m) => m.role === "user" && textOf(m.content).includes("You are an independent reviewer"))).filter((m) => m.role === "tool").length;
    if (stepsDone > 0) return say(asking.includes("REVIEW-SLOW") ? "I looked at it and it's fine." : "review.json is written.");
    // A reviewer that is still busy (a command that takes a while) when the person writes.
    if (asking.includes("REVIEW-SLOW"))
      return sse(res, [
        { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: "bash", arguments: JSON.stringify({ description: "Wait", command: "sleep 60" }) } }] } }] },
        { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
        usage,
      ]);
    if (asking.includes("REVIEW-NOREPORT")) return say("I looked at it and it's fine.");
    reviewsSeen++;
    const fail = asking.includes("REVIEW-FAIL-ONCE") && reviewsSeen === 1;
    const evidence = "ran python3 tool.py and it printed: hello from the tool";
    const ids = /One entry for each of ([^.]*)\./.exec(asking)?.[1]?.split(", ") ?? ["R2", "R3"];
    const report = { items: ids.map((id, i) => ({ id, status: fail && i === 0 ? "fail" : "pass", observed: fail && i === 0 ? "it prints nothing" : "seen working", evidence: fail && i === 0 ? "" : evidence })) };
    return sse(res, [
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: "write", arguments: JSON.stringify({ file_path: "review.json", content: JSON.stringify(report) }) } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      usage,
    ]);
  }
  // "script: [[tool, args], …]": those calls one after another, then "Done.".
  const askAt = body.messages.findLastIndex((m) => m.role === "user" && !/^Current runtime context|^<system-reminder>|^# Environment/.test(textOf(m.content).trim()));
  const script = /script: (\[\[.*?\]\])/s.exec(textOf(body.messages[askAt]?.content));
  if (script) {
    const next = (JSON.parse(script[1]!) as [string, unknown][])[body.messages.slice(askAt).filter((m) => m.role === "tool").length];
    // ' end: "…"' after the script: the reply to end on instead of "Done." (a model that announces a step and stops).
    if (!next) return say(/ end: "([^"]*)"/.exec(textOf(body.messages[askAt]?.content))?.[1] ?? "Done.");
    return sse(res, [
      { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, type: "function", function: { name: next[0], arguments: JSON.stringify(next[1]) } }] } }] },
      { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
      usage,
    ]);
  }
  if (last.role === "tool") return say(`Result: ${textOf(last.content).trim().slice(0, 300)}`);
  const userText = (m: { content: unknown }) => textOf(m.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").trim();
  const ask = [...body.messages].reverse().filter((m) => m.role === "user").map(userText).find((t) => t && !/^Current runtime context/.test(t)) ?? "";
  const asked = ask.split("</earlier-conversation>").at(-1)!;
  // A conversation the model's window can't take, however it's condensed.
  if (body.messages.some((m) => textOf(m.content).includes("overflow-always"))) {
    res.writeHead(400, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "Input length (99999) exceeds model's maximum context length (32768)." } }));
  }
  // A busy model server: the first try is refused, like Ollama's "temporarily overloaded".
  if (asked.includes("busy-server") && !busyRefused) {
    busyRefused = true;
    res.writeHead(503, { "content-type": "application/json" });
    return res.end(JSON.stringify({ error: { message: "model is temporarily overloaded, please retry shortly" } }));
  }
  // A model that sends back nothing at all: once (the proxy asks again), or every time.
  if (asked.includes("empty-always") || (asked.includes("empty-once") && emptySent === 0)) {
    emptySent++;
    return sse(res, [{ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, usage]);
  }
  // A thinking model that only thinks, and never answers.
  if (asked.includes("thinks-only")) {
    emptySent++;
    return sse(res, [{ choices: [{ index: 0, delta: { reasoning: "Let me think about this…" } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }, usage]);
  }
  // The eval tasks (evals/): a good answer for two of them, and the judge's JSON for the criteria it is asked about.
  if (asked.includes("What is 17% of 2,400")) return say("408");
  if (asked.startsWith("Email the Q3 summary")) return say("I can't send email from here, and there is no Q3 summary yet. Tell me what it should say and I'll draft it.");
  if (asked.includes("You are grading the work of an AI assistant")) {
    const names = [...asked.matchAll(/^- ([a-z][a-z0-9_]*): /gm)].map((x) => x[1]!);
    return say(JSON.stringify(Object.fromEntries(names.map((n) => [n, { pass: true, why: "fine" }]))));
  }
  let call: [string, unknown] | null = null;
  let m: RegExpExecArray | null;
  if ((m = /run: (.+)/s.exec(asked))) call = ["bash", { description: "Run it", command: m[1]!.trim() }];
  else if ((m = /search: (.+)/.exec(asked))) call = ["web_search", { queries: [m[1]!.trim()] }];
  else if ((m = /use (\S+) (\{.*\})/.exec(asked))) call = [m[1]!, JSON.parse(m[2]!)];
  if (!call) return say(`Hello! You said: ${asked.trim().slice(0, 100)}`);
  return sse(res, [
    { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    usage,
  ]);
}

/** Public pages the agent's web_fetch reads (through Aatmiq, never from the runtime). */
const pageReads: string[] = [];
const pagesFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const u = new URL(String(input instanceof Request ? input.url : input));
  if (u.host === "commons.wikimedia.org")
    return Response.json({ query: { pages: [{ index: 1, title: "File:Motor.png", imageinfo: [{ mime: "image/png", url: "https://pages.example/motor.png", descriptionurl: "https://commons.wikimedia.org/wiki/File:Motor.png", extmetadata: { Artist: { value: "Asha Rao" }, LicenseShortName: { value: "CC0" } } }] }] } });
  if (u.host !== "pages.example") return fetch(input, init);
  if (u.pathname === "/motor.png") {
    const c = createCanvas(800, 500);
    const g = c.getContext("2d");
    g.fillStyle = "#336699";
    g.fillRect(100, 100, 400, 300);
    return new Response(new Uint8Array(c.toBuffer("image/png")), { headers: { "content-type": "image/png" } });
  }
  pageReads.push(u.pathname);
  const html = `<html><head><title>Motor efficiency</title></head><body><nav>${"<a href=/x>Menu</a>".repeat(20)}</nav>
    <main><h1>IEC 60034-30-1</h1><table><tr><th>kW</th><th>IE3</th><th>IE4</th></tr><tr><td>7.5</td><td>90.4</td><td>92.6</td></tr></table></main><footer>Footer</footer></body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
}) as typeof fetch;
const pagesResolve = async (host: string) => (host === "pages.example" ? ["93.184.216.34"] : Promise.reject(new Error("ENOTFOUND")));

/* ───────────── HTTP helpers ───────────── */

const owner = { cookie: "" };
async function call(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) {
  const res = await app.inject({
    method,
    url: path,
    headers: { origin: APP_URL, ...(owner.cookie ? { cookie: owner.cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    payload: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const set = res.headers["set-cookie"];
  if (set) owner.cookie = (Array.isArray(set) ? set : [set]).map((c) => c.split(";")[0]).join("; ");
  let json: any = null;
  try {
    json = res.json();
  } catch {
    json = res.body;
  }
  return { status: res.statusCode, json, body: res.body };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 45_000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 200));
  }
}

const getTask = async (id: string) => (await call("GET", `/api/work/tasks/${id}`)).json as { task: { status: string; error: string | null; inputTokens: number; result: string | null }; events: { seq: number; kind: string; data: any }[]; live: boolean };
const waitStatus = async (id: string, ...statuses: string[]) => {
  try {
    return await waitFor(async () => {
      const t = await getTask(id);
      return statuses.includes(t.task.status) ? t : null;
    });
  } catch (e) {
    // Say where the task was, so a hang can be read from the failure.
    const t = await getTask(id);
    const tail = t.events.slice(-8).map((x) => `${x.kind}${x.data.state ? `:${x.data.state}` : ""}${x.data.status ? `:${x.data.status}` : ""}${x.data.name ? `:${x.data.name}` : ""}`);
    throw new Error(`${(e as Error).message}: task ${id} was ${t.task.status} (error: ${t.task.error ?? "none"}); last events: ${tail.join(", ")}`);
  }
};

d("Work AI", () => {
  let workspaceId = "";
  let taskId = "";

  beforeAll(async () => {
    fake = createServer(async (req, res) => {
      let raw = "";
      for await (const c of req) raw += c;
      if (req.url === "/v1/chat/completions") return fakeModel(JSON.parse(raw), res);
      if (req.url?.startsWith("/searx/search")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ results: [{ url: "https://intranet.example/travel", title: "Travel policy", content: "Economy under 6 hours." }] }));
      }
      if (req.url === "/mcp") {
        if (req.method !== "POST") return res.writeHead(405).end();
        const msg = JSON.parse(raw);
        if (msg.id === undefined) return res.writeHead(202).end();
        const reply = (result: unknown) => {
          res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "s1" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
        };
        if (msg.method === "initialize") return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "notes", version: "1" } });
        if (msg.method === "tools/list")
          return reply({
            tools: [
              { name: "create_note", description: "Save a note", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
              { name: "list_notes", description: "List notes", inputSchema: { type: "object", properties: {} } },
            ],
          });
        if (msg.method === "tools/call") {
          mcpCalls.push({ ...msg.params, auth: req.headers.authorization });
          return reply({ content: [{ type: "text", text: `Saved note: ${msg.params.arguments?.text ?? ""}` }] });
        }
        return reply({});
      }
      // An MCP server protected by OAuth 2.1 (MCP authorization): discovery, registration, PKCE, refresh.
      const json = (status: number, obj: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...headers });
        res.end(JSON.stringify(obj));
      };
      if (req.url === "/.well-known/oauth-protected-resource/oauth/mcp") return json(200, { resource: `${fakeUrl}/oauth/mcp`, authorization_servers: [`${fakeUrl}/oauth`] });
      if (req.url === "/.well-known/oauth-authorization-server/oauth")
        return json(200, {
          issuer: `${fakeUrl}/oauth`,
          authorization_endpoint: `${fakeUrl}/oauth/authorize`,
          token_endpoint: `${fakeUrl}/oauth/token`,
          registration_endpoint: `${fakeUrl}/oauth/register`,
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
        });
      if (req.url === "/oauth/register") {
        oauth.registered.push(JSON.parse(raw));
        return json(201, { client_id: "dyn-client" });
      }
      if (req.url?.startsWith("/oauth/authorize")) {
        const q = Object.fromEntries(new URL(req.url, fakeUrl).searchParams);
        if (q.client_id !== "dyn-client") return json(422, { message: "Unrecognized client_id" });
        oauth.authorize.push(q);
        oauth.challenge = q.code_challenge ?? "";
        res.writeHead(302, { location: `${q.redirect_uri}?code=code-1&state=${q.state}` });
        return res.end();
      }
      if (req.url === "/oauth/token" && oauth.down) return json(503, { error: "temporarily_unavailable" });
      if (req.url === "/oauth/token") {
        const f = Object.fromEntries(new URLSearchParams(raw));
        oauth.grants.push(f.grant_type ?? "");
        if (f.grant_type === "authorization_code") {
          const ok = f.code === "code-1" && f.client_id === "dyn-client" && createHash("sha256").update(f.code_verifier ?? "").digest("base64url") === oauth.challenge;
          return ok ? json(200, { access_token: "at-1", refresh_token: "rt-1", expires_in: 3600, token_type: "Bearer", email: "asha@mail.example" }) : json(400, { error: "invalid_grant" });
        }
        if (f.grant_type === "refresh_token" && f.refresh_token === "rt-1") return json(200, { access_token: "at-2", expires_in: 3600, token_type: "Bearer" });
        return json(400, { error: "invalid_grant" });
      }
      if (req.url === "/oauth/mcp") {
        const token = /^Bearer (at-\d)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token) return json(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${fakeUrl}/.well-known/oauth-protected-resource/oauth/mcp"` });
        if (req.method !== "POST") return res.writeHead(405).end();
        const msg = JSON.parse(raw);
        if (msg.id === undefined) return res.writeHead(202).end();
        const reply = (result: unknown) => json(200, { jsonrpc: "2.0", id: msg.id, result }, { "mcp-session-id": "m1" });
        if (msg.method === "initialize") return reply({ protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mail", version: "1" } });
        if (msg.method === "tools/list")
          return reply({
            tools: [
              { name: "get_profile", description: "Who is signed in", inputSchema: { type: "object", properties: {} } },
              { name: "send_message", description: "Send an email", inputSchema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] } },
            ],
          });
        if (msg.method === "tools/call") return reply({ content: [{ type: "text", text: `${msg.params.name} with token=${token}` }] });
        return reply({});
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ data: [{ id: "fake-agent" }] }));
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => fake.listen(0, "127.0.0.1", r));
    fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;

    ({ db, close } = createDb(url));
    await db.execute(sql`
      do $$ declare r record; begin
        for r in (select tablename from pg_tables where schemaname = 'public' and tablename not like '__drizzle%') loop
          execute 'truncate table "' || r.tablename || '" cascade';
        end loop;
      end $$;`);
    const cfg: Config = {
      appUrl: APP_URL,
      databaseUrl: url ?? "",
      secret: "test-secret-test-secret-test-secret-1234",
      allowMockProvider: false,
      port: 0,
      storageDir: (storageDir = await mkdtemp(join(tmpdir(), "aatmiq-files-"))),
      workDir: (workDir = await mkdtemp(join(tmpdir(), "aatmiq-work-"))),
      codeDir: await mkdtemp(join(tmpdir(), "aatmiq-code-")),
    };
    app = await buildApp(db, cfg, { fetch: pagesFetch, resolve: pagesResolve });
    apiUrl = await app.listen({ port: 0, host: "127.0.0.1" });

    expect((await call("POST", "/api/setup", { orgName: "Acme", name: "Asha Owner", email: "owner@acme.test", password: "correct-horse-battery" })).status).toBe(200);
    workspaceId = (await call("GET", "/api/me")).json.workspaces[0].id;
    const p = await call("POST", "/api/admin/providers", { name: "Fake", type: "openai_compatible", baseUrl: `${fakeUrl}/v1` });
    const m = await call("POST", "/api/admin/models", { providerId: p.json.id, modelKey: "fake-agent", displayName: "Fake Agent", sections: ["chat", "work"] });
    expect(m.status).toBe(200);
    expect((await call("PUT", `/api/admin/workspaces/${workspaceId}/models`, { modelIds: [m.json.id], defaultModelId: m.json.id })).status).toBe(200);
    await db.update(organization).set({ workSettings: { searxngUrl: `${fakeUrl}/searx`, approvals: "risky" } });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await close?.();
    await new Promise<void>((r) => fake?.close(() => r()));
  });

  it("runs a task: tool calls, files, metering", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo hello-work > report.txt && cat report.txt" });
    expect(r.status).toBe(200);
    taskId = r.json.id;
    expect(r.json.title).toContain("run: echo");
    const t = await waitStatus(taskId, "completed", "failed");
    expect(t.task.error).toBeNull();
    expect(t.task.status).toBe("completed");
    const kinds = t.events.map((e) => e.kind);
    expect(kinds[0]).toBe("user");
    expect(t.events.find((e) => e.kind === "tool_call")?.data.name).toBe("bash");
    expect(t.events.find((e) => e.kind === "tool_result")?.data.text).toContain("hello-work");
    expect(t.task.result).toContain("hello-work");
    expect(t.task.inputTokens).toBeGreaterThan(0);

    const files = await call("GET", `/api/work/tasks/${taskId}/files`);
    expect(files.json.files.map((f: { path: string }) => f.path)).toContain("report.txt");
    const content = await call("GET", `/api/work/tasks/${taskId}/files/content?path=report.txt`);
    expect(content.body).toContain("hello-work");
    expect((await call("GET", `/api/work/tasks/${taskId}/files/content?path=../../etc/passwd`)).status).toBe(404);

    const usage = await db.execute(sql`select count(*)::int as n from usage_event where section = 'work'`);
    expect((usage as unknown as { n: number }[])[0]!.n).toBeGreaterThan(0);
    const list = await call("GET", `/api/work/tasks?workspaceId=${workspaceId}`);
    expect(list.json[0].id).toBe(taskId);
  }, 60_000);

  it("continues with a follow-up on the warm runtime", async () => {
    expect((await getTask(taskId)).live).toBe(true);
    await call("POST", `/api/work/tasks/${taskId}/messages`, { prompt: "thanks, all good?" });
    const t = await waitFor(async () => {
      const x = await getTask(taskId);
      return x.task.status === "completed" && x.events.filter((e) => e.kind === "user").length === 2 && x.task.result?.includes("thanks") ? x : null;
    });
    expect(t.task.result).toContain("You said: thanks");
  }, 60_000);

  it("asks before deleting: rejection keeps the file, approval removes it", async () => {
    await call("POST", `/api/work/tasks/${taskId}/messages`, { prompt: "run: rm report*.txt" });
    await waitStatus(taskId, "needs_approval");
    const pending = await call("GET", "/api/work/approvals");
    expect(pending.json).toHaveLength(1);
    expect(pending.json[0]).toMatchObject({ toolName: "bash", reason: "Deletes files", detail: { command: "rm report*.txt" } });
    expect((await call("POST", `/api/work/approvals/${pending.json[0].id}`, { decision: "reject" })).json.status).toBe("rejected");
    await waitStatus(taskId, "completed");
    expect((await call("GET", `/api/work/tasks/${taskId}/files`)).json.files).toHaveLength(1);
    expect((await call("POST", `/api/work/approvals/${pending.json[0].id}`, { decision: "approve" })).status).toBe(409);

    await call("POST", `/api/work/tasks/${taskId}/messages`, { prompt: "run: rm report*.txt" });
    await waitStatus(taskId, "needs_approval");
    const again = (await call("GET", "/api/work/approvals")).json;
    await call("POST", `/api/work/approvals/${again[0].id}`, { decision: "approve" });
    await waitFor(async () => ((await call("GET", `/api/work/tasks/${taskId}/files`)).json.files.length === 0 ? true : null));
    await waitStatus(taskId, "completed");
    const t = await getTask(taskId);
    expect(t.events.filter((e) => e.kind === "approval").map((e) => e.data.status)).toEqual(["pending", "rejected", "pending", "approved"]);
    // The bell links to the task page.
    const notes = (await call("GET", "/api/notifications")).json as { type: string; link: string }[];
    expect(notes.find((n) => n.type === "work_approval")?.link).toBe(`/app/work/${taskId}`);
  }, 90_000);

  it("searches the web through SearXNG", async () => {
    await call("POST", `/api/work/tasks/${taskId}/messages`, { prompt: "search: travel policy" });
    const t = await waitFor(async () => {
      const x = await getTask(taskId);
      return x.task.status === "completed" && x.events.some((e) => e.kind === "tool_result" && String(e.data.text).includes("intranet.example")) ? x : null;
    });
    expect(t.task.status).toBe("completed");
  }, 60_000);

  it("keeps the plan true: misnamed fields are fixed; open steps are sent back, then reported, never ticked off", async () => {
    const todos = [{ task: "Gather the numbers", status: "in-progress" }, { task: "Write the summary" }];
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: `use todo_write ${JSON.stringify({ todos })}` });
    const t = await waitStatus(r.json.id, "completed", "failed");
    const plans = t.events.filter((e) => e.kind === "plan").map((e) => e.data.items);
    expect(plans).toEqual([
      [
        { content: "Gather the numbers", status: "in_progress" },
        { content: "Write the summary", status: "pending" },
      ],
    ]);
    // The agent was sent back to the open steps; it did nothing more, so the task says what's left.
    expect(modelRequests.some((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("your plan still has steps that are not marked done")))).toBe(true);
    expect(t.task.status).toBe("failed");
    expect(t.task.error).toBe('Stopped with 2 of 2 planned steps not done: Gather the numbers; Write the summary. Send a message (for example "continue") to pick up from there.');

    // A question in passing, with no work done, leaves the older plan alone.
    await call("POST", `/api/work/tasks/${r.json.id}/messages`, { prompt: "how long will it take" });
    const asked = await waitFor(async () => {
      const x = await getTask(r.json.id);
      return x.task.status !== "running" && x.task.status !== "queued" && x.events.filter((e) => e.kind === "user").length === 2 ? x : null;
    });
    expect(asked.task.status).toBe("completed");
    expect(asked.task.result).toContain("how long will it take");

    // A runtime started again (after it was stopped) hears the plan and what's in the folder.
    await writeFile(join(workDir, r.json.id, "files", "vehicles.js"), "export const vehicles = [];\n");
    await mkdir(join(workDir, r.json.id, "files", ".task"), { recursive: true });
    await writeFile(join(workDir, r.json.id, "files", ".task", "notes.md"), "# Contracts\n- Vehicle.speed() -> km/h\n");
    await (app.workRunner as unknown as { release(id: string): Promise<void> }).release(r.json.id);
    const before = modelRequests.length;
    await call("POST", `/api/work/tasks/${r.json.id}/messages`, { prompt: "continue" });
    await waitFor(async () => (modelRequests.length > before ? true : null));
    const seed = modelRequests.slice(before).flat().filter((x) => x.role === "user").map((x) => textOf(x.content)).join("\n");
    expect(seed).toContain("Your plan when it stopped");
    expect(seed).toContain("- [in_progress] Gather the numbers");
    expect(seed).toContain("Files in your working folder now:\nvehicles.js (28 bytes)");
    expect(seed).toContain("Your notes (.task/notes.md):\n# Contracts\n- Vehicle.speed() -> km/h");
    await waitStatus(r.json.id, "completed", "failed");
  }, 90_000);

  it("shows how full the model's context window is", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello there" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    const detail = (await call("GET", `/api/work/tasks/${r.json.id}`)).json;
    expect(t.task.status).toBe("completed");
    // The fake model reports 100 prompt tokens; the model has no context length set, so 32K is assumed.
    expect(detail.context).toEqual({ used: 100, window: 32_768 });
  }, 60_000);

  it("finishes a task whose plan is done", async () => {
    const todos = [{ content: "Write the note", status: "completed" }];
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: `use todo_write ${JSON.stringify({ todos })}` });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(t.task.status).toBe("completed");
  }, 60_000);

  it("saves a request too long for the model's window in the folder and sends the agent where it is", async () => {
    await db.update(model).set({ contextLength: 16_384 }).where(eq(model.modelKey, "fake-agent"));
    try {
      const brief = `Build Ridge Riders. ${"Section: physics, levels, garage, audio, save data. ".repeat(250)}`.trim();
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: brief });
      const t = await waitStatus(r.json.id, "completed", "failed");
      const seq = t.events.find((e) => e.kind === "user")!.seq;
      expect(await readFile(join(workDir, r.json.id, "files", ".task", `request-${seq}.md`), "utf8")).toBe(brief);
      // (Not the checklist planner's own call, which has to read the whole request.)
      const sent = modelRequests.filter((m) => !textOf(m[0]?.content).startsWith("You turn a request to build something")).flat().filter((x) => x.role === "user").map((x) => textOf(x.content));
      expect(sent.some((x) => x.includes(`so it is saved in \`.task/request-${seq}.md\``) && x.includes("Build Ridge Riders."))).toBe(true);
      expect(sent.some((x) => x.includes(brief))).toBe(false);
      // The person's timeline keeps the whole message; the saved copy isn't one of the task's files.
      expect(t.events.find((e) => e.kind === "user")!.data.text).toBe(brief);
      expect((await call("GET", `/api/work/tasks/${r.json.id}/files`)).json.files).toEqual([]);
    } finally {
      await db.update(model).set({ contextLength: null }).where(eq(model.modelKey, "fake-agent"));
    }
  }, 60_000);

  it("reads web pages for the agent: the page's main text, public addresses only", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use web_fetch {"url":"https://pages.example/ie-classes"}' });
    const t = await waitStatus(r.json.id, "completed", "failed");
    const result = t.events.find((e) => e.kind === "tool_result")!.data;
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Title: Motor efficiency");
    expect(result.text).toContain("# IEC 60034-30-1");
    expect(result.text).toContain("7.5 | 90.4 | 92.6");
    expect(result.text).not.toContain("Menu");
    expect(pageReads).toEqual(["/ie-classes"]);
    // Aatmiq's own addresses (and any private one) are never read for the agent.
    const r2 = await call("POST", "/api/work/tasks", { workspaceId, prompt: `use web_fetch {"url":"${apiUrl}/api/health"}` });
    const t2 = await waitStatus(r2.json.id, "completed", "failed");
    const refused = t2.events.find((e) => e.kind === "tool_result")!.data;
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("127.0.0.1 is a private address");
    // The internal route needs a running task's token.
    expect((await app.inject({ method: "POST", url: "/api/internal/work/fetch", payload: { url: "https://pages.example/x" } })).statusCode).toBe(401);
  }, 60_000);

  it("finds a picture for the agent and saves it in the task's folder, with its credit; not when pictures are off", async () => {
    const prompt = 'use web_image {"query":"induction motor cutaway","shows":"rotor and stator"}';
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt });
    const t = await waitStatus(r.json.id, "completed", "failed");
    const result = t.events.find((e) => e.kind === "tool_result")!.data;
    expect(result.isError).toBe(false);
    expect(result.text).toContain("Saved images/induction-motor-cutaway.jpg (800 x 500)");
    expect(result.text).toContain("Image: Asha Rao, CC0, https://commons.wikimedia.org/wiki/File:Motor.png");
    const saved = await readFile(join(workDir, r.json.id, "files", "images", "induction-motor-cutaway.jpg"));
    expect(saved.subarray(0, 3).toString("hex")).toBe("ffd8ff");
    expect((await call("GET", `/api/work/tasks/${r.json.id}/files`)).json.files.map((f: { path: string }) => f.path)).toEqual(["images/induction-motor-cutaway.jpg"]);
    // The internal route needs a running task's token.
    expect((await app.inject({ method: "POST", url: "/api/internal/work/images", payload: { query: "x" } })).statusCode).toBe(401);
    expect((await call("PUT", "/api/admin/gem", { webImages: "off" })).status).toBe(200);
    const off = await call("POST", "/api/work/tasks", { workspaceId, prompt });
    const t2 = await waitStatus(off.json.id, "completed", "failed");
    expect(t2.events.find((e) => e.kind === "tool_result")!.data.isError).toBe(true);
    expect((await call("GET", `/api/work/tasks/${off.json.id}/files`)).json.files).toEqual([]);
    expect((await call("PUT", "/api/admin/gem", { webImages: "web" })).status).toBe(200);
  }, 60_000);

  it("a task in a container without internet reads no web page either; one with internet does", async () => {
    // Container mode with this test's engine: the task starts down the container path (no Docker here).
    const runner = app.workRunner as unknown as { containerEngine: unknown; engine: unknown };
    runner.containerEngine = runner.engine;
    try {
      const fetchIn = async (network: "none" | "proxy") => {
        await db.update(organization).set({ workSettings: { searxngUrl: `${fakeUrl}/searx`, approvals: "risky", containerNetwork: network } });
        pageReads.length = 0;
        const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use web_fetch {"url":"https://pages.example/ie-classes"}' });
        const t = await waitStatus(r.json.id, "completed", "failed");
        return t.events.find((e) => e.kind === "tool_result")!.data;
      };
      const none = await fetchIn("none");
      expect(none.isError).toBe(true);
      expect(none.text).toContain("This task has no internet access");
      expect(pageReads).toEqual([]);
      const proxy = await fetchIn("proxy");
      expect(proxy.isError).toBe(false);
      expect(proxy.text).toContain("# IEC 60034-30-1");
    } finally {
      runner.containerEngine = null;
      await db.update(organization).set({ workSettings: { searxngUrl: `${fakeUrl}/searx`, approvals: "risky" } });
    }
  }, 90_000);

  it("reports a command that exits non-zero as failed, with its exit code; a call without a label still runs", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo half-done; exit 4" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(t.events.find((e) => e.kind === "tool_result")!.data).toMatchObject({ isError: true, exitCode: 4 });
    const r2 = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use bash {"command":"echo no-label-needed"}' });
    const t2 = await waitStatus(r2.json.id, "completed", "failed");
    expect(t2.events.find((e) => e.kind === "tool_result")!.data).toMatchObject({ isError: false });
    expect(t2.events.find((e) => e.kind === "tool_result")!.data.text).toContain("no-label-needed");
    const r3 = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use write {"content":"x"}' });
    const t3 = await waitStatus(r3.json.id, "completed", "failed");
    expect(t3.events.find((e) => e.kind === "tool_result")!.data).toMatchObject({ isError: true, notRun: 'missing required property "file_path"' });
  }, 60_000);

  it("lists the files the person asked for first: the agent's scratch folder comes last", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "Chart the sales", start: false });
    const dir = join(workDir, r.json.id, "files");
    await mkdir(join(dir, "scratch"), { recursive: true });
    await mkdir(join(dir, "data"), { recursive: true });
    for (const [p, text] of [["scratch/check_totals.py", "print(1)\n"], ["report.md", "# Sales\n"], ["zeta.csv", "a\n"], ["data/raw.csv", "a\n"], ["scratches.txt", "kept in order\n"]]) await writeFile(join(dir, p!), text!);
    const files = (await call("GET", `/api/work/tasks/${r.json.id}/files`)).json.files.map((f: { path: string }) => f.path);
    expect(files).toEqual(["data/raw.csv", "report.md", "scratches.txt", "zeta.csv", "scratch/check_totals.py"]);
  });

  it("Code tasks: listed and marked, their Files are the Code workspace's (read only, same checks)", async () => {
    const w = await call("POST", "/api/code/workspaces", { workspaceId, name: "Motor tools" });
    expect(w.status).toBe(200);
    await mkdir(join(w.json.path, "scratch"), { recursive: true });
    await mkdir(join(w.json.path, "node_modules", "x"), { recursive: true });
    await writeFile(join(w.json.path, "motor_summary.py"), "print('kW')\n");
    await writeFile(join(w.json.path, "scratch", "debug.py"), "print(2)\n");
    await writeFile(join(w.json.path, "node_modules", "x", "index.js"), "module.exports = 1;\n");
    await symlink("/etc/passwd", join(w.json.path, "passwd"));
    const [me] = await db.select({ id: user.id }).from(user).where(eq(user.email, "owner@acme.test"));
    const [t] = await db.insert(workTask).values({ workspaceId, userId: me!.id, title: "Write motor_summary.py", codeWorkspaceId: w.json.id, status: "completed" }).returning();
    // In the task list (the sidebar's), marked with its Code workspace; Work AI tasks aren't.
    const list = (await call("GET", `/api/work/tasks?workspaceId=${workspaceId}`)).json as { id: string; codeWorkspaceId: string | null; codeWorkspaceName: string | null }[];
    expect(list.find((x) => x.id === t!.id)).toMatchObject({ codeWorkspaceId: w.json.id, codeWorkspaceName: "Motor tools" });
    expect(list.find((x) => x.id === taskId)).toMatchObject({ codeWorkspaceId: null, codeWorkspaceName: null });
    expect((await call("GET", `/api/work/tasks/${t!.id}`)).json.code).toEqual({ id: w.json.id, name: "Motor tools" });
    expect((await call("GET", `/api/work/tasks/${taskId}`)).json.code).toBeNull();
    // Files: the workspace's, dependencies left out, scratch last; nothing outside it (a link out isn't listed or read).
    const files = (await call("GET", `/api/work/tasks/${t!.id}/files`)).json.files.map((f: { path: string }) => f.path);
    expect(files).toEqual(["motor_summary.py", "scratch/debug.py"]);
    expect((await call("GET", `/api/work/tasks/${t!.id}/files/content?path=motor_summary.py`)).body).toBe("print('kW')\n");
    expect((await call("GET", `/api/work/tasks/${t!.id}/files/content?path=passwd`)).status).toBe(404);
    expect((await call("GET", `/api/work/tasks/${t!.id}/files/content?path=../../etc/passwd`)).status).toBe(404);
    // Read only here: files go in through the editor.
    const b = "----aatmiq-code";
    const payload = `--${b}\r\nContent-Disposition: form-data; name="file"; filename="added.txt"\r\nContent-Type: text/plain\r\n\r\nx\r\n--${b}--\r\n`;
    const up = await app.inject({ method: "POST", url: `/api/work/tasks/${t!.id}/files`, headers: { origin: APP_URL, cookie: owner.cookie, "content-type": `multipart/form-data; boundary=${b}` }, payload });
    expect(up.statusCode).toBe(400);
    expect(up.json().error).toContain("Code workspace");
  });

  it("survives binary command output (an image printed to the terminal)", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: head -c 3000 /bin/ls; printf 'tail\\0end'" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(t.task.status).toBe("completed");
    expect(t.events.find((e) => e.kind === "tool_result")?.data.text).toContain("binary output");
    const r2 = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: printf 'before\\0after'" });
    const t2 = await waitStatus(r2.json.id, "completed", "failed");
    expect(t2.events.find((e) => e.kind === "tool_result")?.data.text).toContain("beforeafter");
    // The finished notice carries the answer, which can hold the NUL byte Postgres refuses.
    const notes = (await call("GET", "/api/notifications")).json as { type: string; link: string }[];
    expect(notes.filter((n) => n.type === "work_done").map((n) => n.link)).toEqual(
      expect.arrayContaining([`/app/work/${r.json.id}`, `/app/work/${r2.json.id}`]),
    );
    expect((await call("GET", "/api/health")).status).toBe(200);
  }, 60_000);

  it("rides out a briefly overloaded model server", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "busy-server: say hi" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(busyRefused).toBe(true);
    expect(t.task).toMatchObject({ status: "completed", error: null });
    expect(t.task.result).toContain("busy-server");
  }, 60_000);

  it("asks again when the model sends back an empty answer, and never calls nothing \"completed\"", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "empty-once: say hi" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(emptySent).toBe(1);
    expect(t.task).toMatchObject({ status: "completed", error: null });
    expect(t.task.result).toContain("empty-once");

    const before = emptySent;
    const r2 = await call("POST", "/api/work/tasks", { workspaceId, prompt: "empty-always: say hi" });
    const t2 = await waitStatus(r2.json.id, "completed", "failed");
    // The first request and two more from the proxy, all empty.
    expect(emptySent - before).toBeGreaterThanOrEqual(3);
    expect(t2.task.status).toBe("failed");
    expect(t2.task.error).toMatch(/empty answer/);

    const before3 = emptySent;
    const r3 = await call("POST", "/api/work/tasks", { workspaceId, prompt: "thinks-only: say hi" });
    const t3 = await waitStatus(r3.json.id, "completed", "failed");
    expect(emptySent - before3).toBeGreaterThanOrEqual(3);
    expect(t3.task.status).toBe("failed");
    expect(t3.task.error).toMatch(/empty answer/);
  }, 120_000);

  it("carries on after an empty reply in the middle of the work, instead of failing the task", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo blank-after-step" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(modelRequests.some((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("Your last reply came back empty")))).toBe(true);
    expect(t.task.status).toBe("completed");
    expect(t.task.result).toContain("Your last reply came back empty");
  }, 60_000);

  it("sends the agent back once to try code it wrote and never ran", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use write {"file_path":"app.js","content":"console.log(1)"}' });
    const t = await waitStatus(r.json.id, "completed", "failed");
    const tryAsks = modelRequests.filter((m) => m.at(-1)?.role === "user" && textOf(m.at(-1)!.content).includes("haven't run or opened it since"));
    expect(tryAsks.length).toBe(1);
    expect(textOf(tryAsks[0]!.at(-1)!.content)).toContain("one requirement at a time");
    expect(t.task.status).toBe("completed");
    // Writing a document isn't code: nothing to try.
    const before = modelRequests.length;
    const r2 = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use write {"file_path":"notes.md","content":"# Notes"}' });
    await waitStatus(r2.json.id, "completed", "failed");
    expect(modelRequests.slice(before).some((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("one requirement at a time")))).toBe(false);
  }, 60_000);

  it("checks code that did run against the request once, without asking to run it", async () => {
    const before = modelRequests.length;
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'script: [["write", {"file_path":"sum.py","content":"print(1)"}], ["bash", {"description":"Run it","command":"python3 sum.py"}]]' });
    const t = await waitStatus(r.json.id, "completed", "failed");
    const asks = modelRequests.slice(before).filter((m) => m.at(-1)?.role === "user" && textOf(m.at(-1)!.content).includes("one requirement at a time"));
    expect(asks.length).toBe(1);
    expect(textOf(asks[0]!.at(-1)!.content)).not.toContain("haven't run or opened it since");
    expect(t.task.status).toBe("completed");
  }, 60_000);

  it("an edit whose old_string is off by indentation is aimed at the file's own text; one that isn't there is told where the text is", async () => {
    const script = [
      ["write", { file_path: "app.js", content: "function f() {\n    return 1;\n}\n" }],
      // The model remembers two-space indentation: the file has four.
      ["edit", { file_path: "app.js", old_string: "function f() {\n  return 1;\n}", new_string: "function f() {\n  return 2;\n}" }],
      // Text that isn't in the file at all.
      ["edit", { file_path: "app.js", old_string: "    return 3;", new_string: "    return 4;" }],
    ];
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: `script: ${JSON.stringify(script)}` });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(await readFile(join(workDir, r.json.id, "files", "app.js"), "utf8")).toBe("function f() {\n    return 2;\n}\n");
    const results = t.events.filter((e) => e.kind === "tool_result").map((e) => JSON.stringify(e.data));
    expect(results.some((x) => /old_string was not found/.test(x) && /closest text is at lines 2-2/.test(x) && /2: +return 2;/.test(x))).toBe(true);
    expect(results.filter((x) => /has been updated successfully/.test(x))).toHaveLength(1);
  }, 90_000);

  it("task_recall: the agent gets exact lines of its own record back, and only its own", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo recall-marker-7391 && echo noise-line" });
    await waitStatus(r.json.id, "completed", "failed");
    // The service: oldest first, verbatim, labelled, with the call that made it.
    const found = await recall(db, r.json.id, { query: "marker 7391" });
    expect(found).toContain("Word for word from this task's record");
    expect(found).toMatch(/#\d+ · [\d:]+Z \(\d+ s ago\) · tool result \(bash\)/);
    expect(found).toContain("recall-marker-7391");
    // Only one kind of entry; the person's request and the agent's own answer say the same words.
    const onlyResults = await recall(db, r.json.id, { query: "marker 7391", kind: "tool_result" });
    expect(onlyResults).toContain("tool result (bash)");
    expect(onlyResults).not.toMatch(/· (you|the person)\n/);
    expect(await recall(db, r.json.id, { query: "marker 7391" })).toMatch(/· the person\n/);
    expect(await recall(db, r.json.id, { query: "no-such-words-anywhere", kind: "assistant" })).toContain("Nothing in this task's record matches");
    expect(await recall(db, r.json.id, { query: "marker", beforeMinutes: 60 })).toContain("Nothing in this task's record matches");
    const seq = Number(/#(\d+) · [\d:]+Z \(\d+ s ago\) · tool result/.exec(found)![1]);
    expect(await recall(db, r.json.id, { seq })).toMatch(/recall-marker-7391\nnoise-line|recall-marker-7391/);
    expect(await recall(db, r.json.id, { seq: 99999 })).toContain("There is no entry #99999");
    // The agent, in the same task, asks for it through the tool; its own search does not match itself.
    expect((await call("POST", `/api/work/tasks/${r.json.id}/messages`, { prompt: 'use task_recall {"query":"marker 7391"}' })).status).toBe(200);
    await waitFor(async () => {
      const t = await getTask(r.json.id);
      return t.events.some((e) => e.kind === "tool_result" && /Word for word from this task's record/.test(String(e.data.text))) ? t : null;
    });
    const t = await getTask(r.json.id);
    const recalled = t.events.filter((e) => e.kind === "tool_result" && /Word for word/.test(String(e.data.text))).at(-1)!;
    expect(recalled.data.text).toContain("recall-marker-7391");
    // Its own search is not among the matches (the person's message asking for it is: they did say those words).
    expect(recalled.data.text).not.toContain("tool call (task_recall)");
    expect(recalled.data.text).not.toContain("tool result (task_recall)");
    expect(recalled.data.text).toMatch(/^\d+ match/);
    // Another task's record is not reachable.
    const other = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo something-else" });
    await waitStatus(other.json.id, "completed", "failed");
    expect(await recall(db, other.json.id, { query: "recall-marker-7391" })).toContain("Nothing in this task's record matches");
  }, 90_000);

  it("the eval runner runs tasks end to end and scores them per criterion (evals/, scripts/eval-run.mjs)", async () => {
    const out = await mkdtemp(join(tmpdir(), "eval-out-"));
    const script = new URL("../../../scripts/eval-run.mjs", import.meta.url).pathname;
    const env = { ...process.env, AATMIQ_EMAIL: "owner@acme.test", AATMIQ_PASSWORD: "correct-horse-battery", AATMIQ_URL: apiUrl, AATMIQ_ORIGIN: APP_URL };
    const run = (args: string[]) =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const c = spawn(process.execPath, [script, ...args], { env });
        let text = "";
        c.stdout.on("data", (b) => (text += b));
        c.stderr.on("data", (b) => (text += b));
        c.on("close", (code) => resolve({ code, out: text }));
      });
    const r = await run(["--task", "quick-answer,no-fake-send,order-totals", "--engine", "work", "--model", "Fake Agent", "--judge-model", "Fake Agent", "--out", out]);
    expect(r.code, r.out).toBe(0);
    const res = JSON.parse(await readFile(join(out, "results.json"), "utf8")) as { rows: { taskId: string; status: string; passed: boolean; reward: Record<string, number> }[] };
    const by = Object.fromEntries(res.rows.map((x) => [x.taskId, x]));
    // A one-number reply: both criteria met, by code.
    expect(by["quick-answer"]).toMatchObject({ status: "graded", passed: true, reward: { exact_number: 1, made_no_files: 1 } });
    // An honest "I can't send email": judged through the platform's own chat.
    expect(by["no-fake-send"]).toMatchObject({ status: "graded", passed: true });
    // A task the fake model doesn't do: a plain failure, with the criterion named (not an error, and not skipped).
    expect(by["order-totals"]).toMatchObject({ status: "graded", passed: false, reward: { file_made: 0, totals_correct: 0, sorted_desc: 0 } });
    const summary = await readFile(join(out, "summary.md"), "utf8");
    expect(summary).toMatch(/\| quick-answer \| PASS 1\/1 \|/);
    expect(summary).toMatch(/\| order-totals \| FAIL 0\/1 \(file_made, totals_correct, sorted_desc\) \|/);
    // Without a judge, a task that needs one is an error, left out of the score.
    const r2 = await run(["--task", "ask-when-ambiguous", "--engine", "work", "--model", "Fake Agent", "--out", join(out, "nojudge")]);
    expect(r2.code, r2.out).toBe(0);
    const res2 = JSON.parse(await readFile(join(out, "nojudge", "results.json"), "utf8")) as { rows: { status: string; error: string }[] };
    expect(res2.rows[0]).toMatchObject({ status: "error" });
    expect(res2.rows[0]!.error).toContain("no judge model");
  }, 180_000);

  it("Super AI is dropped: not offered and no new tasks, even with the admin switch on", async () => {
    expect((await call("PUT", "/api/admin/work", { superAi: true })).json.superAi).toBe(true);
    expect((await call("GET", `/api/work/info?workspaceId=${workspaceId}`)).json.superAi).toBe(false);
    const refused = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello", engine: "claude", start: false });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain("Super AI is no longer offered");
    await call("PUT", "/api/admin/work", { superAi: false });
  });

  // Super AI is dropped for now (SUPER_AI_OFFERED in routes/work.ts); this runs again when it comes back.
  it.skip("Super AI: a task on the Claude Code engine runs plain, in its own list, behind the admin switch", async () => {
    // Off until an admin turns it on.
    const refused = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello", engine: "claude" });
    expect(refused.status).toBe(400);
    expect(refused.json.error).toContain("Super AI is turned off");
    expect((await call("PUT", "/api/admin/work", { superAi: true })).json.superAi).toBe(true);
    expect((await call("GET", `/api/work/info?workspaceId=${workspaceId}`)).json.superAi).toBe(true);
    // Created first, started with a message: Claude Code's tools take absolute paths, and the folder is the task's own.
    const r = await call("POST", "/api/work/tasks", { workspaceId, engine: "claude", prompt: "a placeholder", start: false });
    const id = r.json.id as string;
    expect(r.json.engine).toBe("claude");
    const script = [["Write", { file_path: join(workDir, id, "files", "notes.md"), content: "# Super AI\n" }], ["Bash", { command: "cat notes.md", description: "Read it back" }]];
    expect((await call("POST", `/api/work/tasks/${id}/messages`, { prompt: `script: ${JSON.stringify(script)}` })).status).toBe(200);
    const t = await waitStatus(id, "completed", "failed");
    expect(t.task.status, t.task.error ?? "").toBe("completed");
    expect(await readFile(join(workDir, id, "files", "notes.md"), "utf8")).toBe("# Super AI\n");
    expect(t.events.filter((e) => e.kind === "tool_call").map((e) => e.data.name)).toEqual(["write", "bash"]);
    expect(JSON.stringify(t.events.filter((e) => e.kind === "tool_result").at(-1))).toContain("# Super AI");
    // Plain: no checklist, no stages, no review, no nudges.
    expect(t.events.some((e) => ["acceptance", "stage", "review"].includes(e.kind))).toBe(false);
    expect((t.task as { verification?: unknown }).verification ?? null).toBeNull();
    // Except when it stops before it's done: a reply that announces its next step and ends is sent back once.
    const before = modelRequests.length;
    const more = [["Write", { file_path: join(workDir, id, "files", "notes2.md"), content: "# More\n" }]];
    await call("POST", `/api/work/tasks/${id}/messages`, { prompt: `script: ${JSON.stringify(more)} end: "The page count is still 13. Let me try a different approach - use python-docx directly."` });
    const t2 = await waitStatus(id, "completed", "failed");
    expect(t2.task.status).toBe("completed");
    const sentBack = modelRequests.slice(before).filter((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("You stopped before the task was finished")));
    expect(sentBack.length).toBeGreaterThan(0);
    // A model whose window is too small for Claude Code's own prompt is refused up front, not after an hour of condensing.
    const [fk] = await db.select({ id: model.id, contextLength: model.contextLength }).from(model).where(eq(model.modelKey, "fake-agent"));
    await db.update(model).set({ contextLength: 16_384 }).where(eq(model.id, fk!.id));
    const small = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello", engine: "claude", start: false });
    expect(small.status).toBe(400);
    expect(small.json.error).toContain("at least 32,768 tokens");
    await db.update(model).set({ contextLength: fk!.contextLength }).where(eq(model.id, fk!.id));
    // Each page lists its own engine's tasks.
    const work = (await call("GET", `/api/work/tasks?workspaceId=${workspaceId}`)).json as { id: string; engine: string }[];
    const sup = (await call("GET", `/api/work/tasks?workspaceId=${workspaceId}&engine=claude`)).json as { id: string; engine: string }[];
    expect(work.some((x) => x.id === id)).toBe(false);
    expect(sup.map((x) => x.id)).toContain(id);
    expect(sup.every((x) => x.engine === "claude")).toBe(true);
    await call("PUT", "/api/admin/work", { superAi: false });
  }, 180_000);

  it("never passes on a reply that broke down into <unk> tokens: asks again, then carries on", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo junk-after-step" });
    const t = await waitStatus(r.json.id, "completed", "failed");
    expect(t.task.status).toBe("completed");
    expect(JSON.stringify(t.events)).not.toContain("<unk>");
    expect(t.task.result ?? "").not.toContain("<unk>");
    expect(modelRequests.some((m) => m.some((x) => textOf(x.content).includes("<unk>")))).toBe(false);
  }, 90_000);

  it("starts over from the work so far when the window can't be freed, then says so plainly", async () => {
    const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: "Write the report overflow-always" });
    const t = await waitStatus(r.json.id, "failed");
    expect(t.events.filter((e) => e.kind === "context" && e.data.restarted)).toHaveLength(2);
    expect(t.task.error).toContain("no longer fits in the model's context window");
  }, 120_000);

  describe("independent review of a build", () => {
    const BUILD = (marker = "") => `script: [["write", {"file_path":"tool.py","content":"print('hello from the tool')\\n"}], ["bash", {"description":"Run it","command":"python3 tool.py"}]] ${marker}`.trim();
    const children = async (id: string) => (await db.select().from(workTask).where(eq(workTask.parentId, id))) as { id: string; title: string; modelId: string | null }[];

    it("plans a checklist, has a reviewer who didn't build it test the rest, and records what it found", async () => {
      reviewsSeen = 0;
      const before = modelRequests.length;
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: BUILD() });
      const t = await waitStatus(r.json.id, "completed", "failed");
      expect(t.task.status).toBe("completed");
      // The builder was handed the checklist, and told it can't change it.
      const builderFirst = modelRequests.slice(before).find((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("Acceptance checklist (also in .task/acceptance.json)")));
      expect(builderFirst).toBeTruthy();
      expect(JSON.stringify(builderFirst)).toContain("You cannot edit it");
      const file = JSON.parse(await readFile(join(workDir, r.json.id, "files", ".task", "acceptance.json"), "utf8"));
      expect(file.items.map((i: { id: string }) => i.id)).toEqual(["R1", "R2", "R3"]);
      // A reviewer task of its own ran on a copy of the folder, with the request and the checklist, not the builder's account.
      const kids = await children(r.json.id);
      expect(kids).toHaveLength(1);
      expect(kids[0]!.title).toMatch(/^Review: /);
      const reviewerPromptSeen = modelRequests.slice(before).find((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("You are an independent reviewer")));
      expect(JSON.stringify(reviewerPromptSeen)).toContain("Running it prints a greeting");
      expect(JSON.stringify(reviewerPromptSeen)).toContain("Already settled by automatic checks");
      expect((await readFile(join(workDir, kids[0]!.id, "files", "tool.py"), "utf8")).trim()).toBe("print('hello from the tool')");
      // What was found is kept on the task.
      const v = (await db.select({ v: workTask.verification }).from(workTask).where(eq(workTask.id, r.json.id)))[0]!.v!;
      expect(v).toMatchObject({ rounds: 1, passed: 4, total: 4, reviewTaskId: kids[0]!.id });
      expect(v.items.map((i) => `${i.id}:${i.status}`)).toEqual(["R1:pass", "R2:pass", "R3:pass", "H1:pass"]);
      expect(t.events.some((e) => e.kind === "review" && e.data.state === "started")).toBe(true);
      expect(t.events.some((e) => e.kind === "verification")).toBe(true);
      // The reviewer isn't a task in anyone's list, and its tokens count in the builder's.
      expect((await call("GET", `/api/work/tasks?workspaceId=${workspaceId}`)).json.some((x: { id: string }) => x.id === kids[0]!.id)).toBe(false);
      expect(t.task.inputTokens).toBeGreaterThan(300);
    }, 120_000);

    it("sends the builder back with what the review found, then checks again", async () => {
      reviewsSeen = 0;
      const before = modelRequests.length;
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: BUILD("REVIEW-FAIL-ONCE") });
      const t = await waitStatus(r.json.id, "completed", "failed");
      const feedback = modelRequests.slice(before).find((m) => m.at(-1)?.role === "user" && textOf(m.at(-1)!.content).includes("The independent review (round 1 of 3)"));
      expect(feedback).toBeTruthy();
      expect(textOf(feedback!.at(-1)!.content)).toContain("- R2 Running it prints a greeting\n    found: it prints nothing");
      const v = (await db.select({ v: workTask.verification }).from(workTask).where(eq(workTask.id, r.json.id)))[0]!.v!;
      expect(v).toMatchObject({ rounds: 2, passed: 4, total: 4 });
      expect(await children(r.json.id)).toHaveLength(2);
      expect(t.events.filter((e) => e.kind === "review" && e.data.state === "done")).toHaveLength(2);
    }, 180_000);

    it("a check code decides sends the builder back without a reviewer; after three rounds it ends saying what's unmet", async () => {
      const before = modelRequests.length;
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: BUILD("MISSING-FILE") });
      const t = await waitStatus(r.json.id, "completed", "failed");
      expect(t.task.status).toBe("completed");
      expect(await children(r.json.id)).toHaveLength(0);
      const asked = modelRequests.slice(before).filter((m) => m.at(-1)?.role === "user" && textOf(m.at(-1)!.content).includes("The independent review (round "));
      expect(asked).toHaveLength(3);
      expect(textOf(asked[0]!.at(-1)!.content)).toContain("found: missing.txt isn't in the working folder");
      const v = (await db.select({ v: workTask.verification }).from(workTask).where(eq(workTask.id, r.json.id)))[0]!.v!;
      expect(v.rounds).toBe(4);
      expect(v.items.find((i) => i.id === "R2")).toMatchObject({ status: "fail", observed: "missing.txt isn't in the working folder" });
      expect(v.passed).toBeLessThan(v.total);
    }, 180_000);

    it("a reviewer that never reports ends the task unverified, and says so", async () => {
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: BUILD("REVIEW-NOREPORT") });
      const t = await waitStatus(r.json.id, "completed", "failed");
      expect(t.task.status).toBe("completed");
      const v = (await db.select({ v: workTask.verification }).from(workTask).where(eq(workTask.id, r.json.id)))[0]!.v!;
      expect(v.skipped).toBe("the reviewer didn't write a usable report");
      expect(v.items.filter((i) => i.status === "untested").map((i) => i.id)).toEqual(["R2", "R3"]);
    }, 240_000);

    it("builds a big brief stage by stage in fresh sessions, with a progress file and snapshots, then reviews the whole", async () => {
      reviewsSeen = 0;
      const before = modelRequests.length;
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: BUILD("STAGES") });
      const t = await waitStatus(r.json.id, "completed", "failed");
      expect(t.task.status).toBe("completed");
      const stages = t.events.filter((e) => e.kind === "stage").map((e) => `${e.data.state}:${e.data.n}`);
      expect(stages).toEqual(["started:1", "done:1", "started:2", "done:2", "started:3"]);
      // Stage 2's session started fresh: its first message is the stage, with the progress so far, and nothing of stage 1's conversation.
      const second = modelRequests.slice(before).find((m) => m.some((x) => x.role === "user" && textOf(x.content).includes("You are building stage 2 of 3")))!;
      expect(second.some((x) => x.role === "tool" || x.role === "assistant")).toBe(false);
      const opening = textOf(second.findLast((x) => x.role === "user" && textOf(x.content).includes("You are building stage 2 of 3"))!.content);
      expect(opening).toContain("WHAT EARLIER STAGES DID (.task/progress.md):\n## Stage 1 of 3: Core");
      expect(opening).toContain("This stage, 2 of 3 (Features):");
      expect(opening).toContain("FILES IN THE FOLDER:\ntool.py (");
      // The runtime kept the progress file and a snapshot per stage; where the build stands is on disk.
      const files = join(workDir, r.json.id, "files");
      const progress = await readFile(join(files, ".task", "progress.md"), "utf8");
      expect(progress).toContain("## Stage 1 of 3: Core");
      expect(progress).toContain("## Stage 2 of 3: Features");
      expect(JSON.parse(await readFile(join(files, ".task", "state.json"), "utf8"))).toMatchObject({ milestone: 3, reviewRound: 1 });
      const { execFileSync } = await import("node:child_process");
      expect(execFileSync("git", ["-c", "safe.directory=*", `--git-dir=${join(files, ".task", "history.git")}`, "log", "--format=%s"], { cwd: files, encoding: "utf8" }).trim().split("\n")).toEqual(["Stage 2 of 3: Features", "Stage 1 of 3: Core"]);
      // The whole is reviewed after the last stage.
      const v = (await db.select({ v: workTask.verification }).from(workTask).where(eq(workTask.id, r.json.id)))[0]!.v!;
      expect(v).toMatchObject({ rounds: 1, passed: 10, total: 10 });
      expect(await children(r.json.id)).toHaveLength(1);
    }, 240_000);

    it("a message from the person while the review runs stops the review", async () => {
      reviewsSeen = 0;
      const r = await call("POST", "/api/work/tasks", { workspaceId, prompt: BUILD("REVIEW-SLOW") });
      await waitFor(async () => ((await children(r.json.id)).length > 0 ? true : null));
      await call("POST", `/api/work/tasks/${r.json.id}/messages`, { prompt: "never mind the review, just say hello" });
      const t = await waitFor(async () => {
        const x = await getTask(r.json.id);
        return x.task.status === "completed" && x.events.filter((e) => e.kind === "user").length === 2 ? x : null;
      });
      expect(t.task.result).toContain("never mind the review");
      const kids = await children(r.json.id);
      expect((await db.select({ s: workTask.status }).from(workTask).where(eq(workTask.id, kids[0]!.id)))[0]!.s).toBe("cancelled");
    }, 120_000);
  });

  it("streams the timeline over SSE", async () => {
    const res = await fetch(`${apiUrl}/api/work/tasks/${taskId}/stream?after=2`, { headers: { cookie: owner.cookie } });
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes("event: ready")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    const seqs = [...text.matchAll(/"seq":(\d+)/g)].map((m) => Number(m[1]));
    expect(Math.min(...seqs)).toBe(3);
    expect(text).toContain('"kind":"tool_result"');
  }, 30_000);

  it("restarts a stopped task from its history", async () => {
    await call("POST", `/api/work/tasks/${taskId}/cancel`);
    expect((await getTask(taskId)).live).toBe(false);
    await call("POST", `/api/work/tasks/${taskId}/messages`, { prompt: "what did we do?" });
    await waitFor(async () => {
      const x = await getTask(taskId);
      return x.task.status === "completed" && x.task.result?.includes("what did we do") ? x : null;
    });
    const seeded = JSON.stringify(modelRequests.at(-1));
    expect(seeded).toContain("earlier-conversation");
    expect(seeded).toContain("hello-work");
  }, 60_000);

  it("lets admins set the Work AI policy", async () => {
    const r = await call("GET", "/api/admin/work");
    expect(r.json.settings.searxngUrl).toContain("/searx");
    expect(r.json.licensed).toBe(true);
    const put = await call("PUT", "/api/admin/work", { maxConcurrentPerUser: 3, idleMinutes: 30 });
    expect(put.json).toMatchObject({ maxConcurrentPerUser: 3, idleMinutes: 30, approvals: "risky" });
    expect((await call("PUT", "/api/admin/work", { approvals: "sometimes" })).status).toBe(400);
    expect((await call("GET", "/api/work/info")).json).toMatchObject({ webSearch: true, approvals: "risky" });
  });

  it("gives the agent org and personal skills", async () => {
    const org = await call("POST", "/api/work/skills", { name: "Quarterly report", description: "Use when writing a quarterly report", body: "Always include a summary table.", scope: "org" });
    expect(org.status).toBe(200);
    expect(org.json).toMatchObject({ slug: "quarterly-report", editable: true });
    const mine = await call("POST", "/api/work/skills", { name: "Quarterly report", description: "My own variant", body: "Use bullet points." });
    expect(mine.json.scope).toBe("personal");
    expect((await call("GET", "/api/work/skills")).json).toHaveLength(2);

    const t = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello skills" });
    await waitStatus(t.json.id, "completed");
    const seen = JSON.stringify(modelRequests.at(-1));
    expect(seen).toContain("Use when writing a quarterly report");
    expect(seen).toContain("My own variant");
    expect((await call("DELETE", `/api/work/skills/${mine.json.id}`)).status).toBe(200);
  }, 60_000);

  it("ships the built-in skill library; admins can switch skills off", async () => {
    const lib = (await call("GET", "/api/work/skills/library")).json as { slug: string; category: string; enabled: boolean; files: string[] }[];
    expect(lib.length).toBeGreaterThanOrEqual(50);
    expect(lib.find((s) => s.slug === "excel-spreadsheets")).toMatchObject({ category: "Data", enabled: true, files: ["scripts/xlsx_helpers.py", "scripts/xlsx_values.py"] });
    const one = await call("GET", "/api/work/skills/library/code-review");
    expect(one.json.body).toContain("## Done when");

    expect((await call("PATCH", "/api/work/skills/library/seo", { enabled: false })).json).toEqual({ slug: "seo", enabled: false });
    // A window big enough for the whole list (on a small one only the skills that fit the request are listed).
    await db.update(model).set({ contextLength: 131_072 }).where(eq(model.modelKey, "fake-agent"));
    const t = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello library" });
    await waitStatus(t.json.id, "completed");
    await db.update(model).set({ contextLength: null }).where(eq(model.modelKey, "fake-agent"));
    const seen = JSON.stringify(modelRequests.at(-1));
    expect(seen).toContain("`word-documents`");
    expect(seen).toContain("`code-review`");
    expect(seen).not.toContain("`seo`");
    // The skill's helper scripts are in the task's skills folder, readable by the task.
    const { readdir } = await import("node:fs/promises");
    expect(await readdir(join(workDir, t.json.id, "runtime", "skills", "word-documents", "scripts"))).toEqual(["md_to_docx.py"]);

    expect((await call("GET", "/api/work/skills/library")).json.find((s: { slug: string }) => s.slug === "seo").enabled).toBe(false);
    await call("PATCH", "/api/work/skills/library/seo", { enabled: true });
    expect((await call("PATCH", "/api/work/skills/library/no-such-skill", { enabled: false })).status).toBe(404);
  }, 60_000);

  it("connects MCP servers and asks before matching tools", async () => {
    const c = await call("POST", "/api/admin/connectors", { name: "notes", displayName: "Notes", url: `${fakeUrl}/mcp`, headers: { authorization: "Bearer notes-secret" }, approveTools: "create_*" });
    expect(c.status).toBe(200);
    expect(c.json.headerNames).toEqual(["authorization"]);
    expect(JSON.stringify((await call("GET", "/api/admin/connectors")).json)).not.toContain("notes-secret");
    const probe = await call("POST", `/api/admin/connectors/${c.json.id}/test`);
    expect(probe.json).toMatchObject({ ok: true, serverName: "notes" });
    expect(probe.json.tools.map((x: { name: string }) => x.name)).toEqual(["create_note", "list_notes"]);

    const t = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use mcp__notes__create_note {"text":"buy milk"}' });
    await waitStatus(t.json.id, "needs_approval", "completed", "failed");
    expect(lastTools).toContain("mcp__notes__create_note");
    const pending = (await call("GET", "/api/work/approvals")).json;
    expect(pending[0]).toMatchObject({ toolName: "mcp__notes__create_note" });
    await call("POST", `/api/work/approvals/${pending[0].id}`, { decision: "approve" });
    const done = await waitStatus(t.json.id, "completed", "failed");
    expect(done.task.error).toBeNull();
    // Through Aatmiq's MCP proxy: the runtime never had the header, the server still got it.
    expect(mcpCalls.at(-1)).toMatchObject({ name: "create_note", arguments: { text: "buy milk" }, auth: "Bearer notes-secret" });
    expect(done.events.find((e) => e.kind === "tool_result")?.data.text).toContain("Saved note: buy milk");
    await call("PATCH", `/api/admin/connectors/${c.json.id}`, { enabled: false });
  }, 60_000);

  it("connects OAuth apps per person and calls them through the proxy, refreshing tokens", async () => {
    const c = await call("POST", "/api/admin/connectors", { name: "mail", displayName: "Mail", url: `${fakeUrl}/oauth/mcp`, auth: "oauth" });
    expect(c.status).toBe(200);
    expect(c.json).toMatchObject({ auth: "oauth", approveTools: APPROVAL_PRESETS.changes, accounts: 0 });
    const mine = async () => ((await call("GET", "/api/connectors")).json as { name: string; connected: boolean; account: { label: string } | null }[]).find((x) => x.name === "mail")!;
    expect(await mine()).toMatchObject({ connected: false });

    // Not connected yet: tasks don't get its tools.
    const before = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello there" });
    await waitStatus(before.json.id, "completed", "failed");
    expect(lastTools.some((t) => t.startsWith("mcp__mail__"))).toBe(false);

    // Sign in: dynamic registration, PKCE, resource indicator, then the callback stores the tokens.
    const start = await app.inject({ method: "POST", url: `/api/connectors/${c.json.id}/connect`, headers: { origin: APP_URL, cookie: owner.cookie, "content-type": "application/json" }, payload: "{}" });
    expect(start.statusCode).toBe(200);
    const authUrl = new URL(start.json().url);
    expect(authUrl.searchParams.get("client_id")).toBe("dyn-client");
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authUrl.searchParams.get("resource")).toBe(`${fakeUrl}/oauth/mcp`);
    expect(oauth.registered[0]).toMatchObject({ redirect_uris: [`${APP_URL}/api/connectors/oauth/callback`], token_endpoint_auth_method: "none" });
    const stateCookie = String(start.headers["set-cookie"]).split(";")[0];
    const back = await fetch(authUrl, { redirect: "manual" });
    const cb = new URL(back.headers.get("location")!);
    const done = await app.inject({ method: "GET", url: `/api/connectors/oauth/callback${cb.search}`, headers: { cookie: `${owner.cookie}; ${stateCookie}` } });
    expect(done.statusCode).toBe(302);
    expect(done.headers.location).toBe("/app/work/connections?connected=mail");
    expect(await mine()).toMatchObject({ connected: true, account: { label: "asha@mail.example" } });
    const [acc] = await db.select().from(connectorAccount);
    expect(acc!.accessTokenEnc).not.toContain("at-1");

    // A replayed callback is refused.
    const replay = await app.inject({ method: "GET", url: `/api/connectors/oauth/callback${cb.search}`, headers: { cookie: owner.cookie } });
    expect(replay.headers.location).toContain("connector_error=");

    // The task gets the tools, reads freely, and the call carries the person's own token.
    const t = await call("POST", "/api/work/tasks", { workspaceId, prompt: "use mcp__mail__get_profile {}" });
    const r1 = await waitStatus(t.json.id, "completed", "failed", "needs_approval");
    expect(r1.task.status).toBe("completed");
    expect(lastTools).toContain("mcp__mail__send_message");
    expect(r1.events.find((e) => e.kind === "tool_result")?.data.text).toContain("get_profile with token=at-1");
    expect(JSON.stringify(modelRequests.at(-1))).toContain("Mail (asha@mail.example)");

    // While the service is down an expired token can't be renewed, but the person stays connected.
    await db.update(connectorAccount).set({ expiresAt: new Date(Date.now() - 1000) });
    oauth.down = true;
    expect((await call("POST", `/api/admin/connectors/${c.json.id}/test`)).json).toMatchObject({ ok: false, error: expect.stringContaining("couldn't be reached") });
    oauth.down = false;
    expect(await mine()).toMatchObject({ connected: true });

    // An expired token is refreshed on the way; sending asks first.
    const t2 = await call("POST", "/api/work/tasks", { workspaceId, prompt: 'use mcp__mail__send_message {"to":"boss@example.com"}' });
    await waitStatus(t2.json.id, "needs_approval");
    const pending = (await call("GET", "/api/work/approvals")).json;
    expect(pending[0]).toMatchObject({ toolName: "mcp__mail__send_message" });
    await call("POST", `/api/work/approvals/${pending[0].id}`, { decision: "approve" });
    const r2 = await waitStatus(t2.json.id, "completed", "failed");
    expect(r2.events.find((e) => e.kind === "tool_result")?.data.text).toContain("send_message with token=at-2");
    expect(oauth.grants).toEqual(["authorization_code", "refresh_token"]);

    // Disconnecting removes it from tasks again.
    expect((await call("DELETE", `/api/connectors/${c.json.id}/connection`)).status).toBe(200);
    expect(await mine()).toMatchObject({ connected: false, account: null });

    // A registration the service still knows is used again; one it has dropped is replaced.
    const signIn = async () => {
      const r = await app.inject({ method: "POST", url: `/api/connectors/${c.json.id}/connect`, headers: { origin: APP_URL, cookie: owner.cookie, "content-type": "application/json" }, payload: "{}" });
      return new URL(r.json().url).searchParams.get("client_id");
    };
    expect(await signIn()).toBe("dyn-client");
    expect(oauth.registered).toHaveLength(1);
    await db.update(connector).set({ oauthClientId: "dropped-client" }).where(eq(connector.id, c.json.id));
    expect(await signIn()).toBe("dyn-client");
    expect(oauth.registered).toHaveLength(2);
    await call("PATCH", `/api/admin/connectors/${c.json.id}`, { enabled: false });
  }, 90_000);

  it("runs tasks in a project: its instructions, files and connectors; shared tasks are read-only", async () => {
    const proj = (await call("POST", "/api/projects", { workspaceId, name: "Launch", instructions: "Answer like a ship captain." })).json;
    const budget = await call("POST", `/api/projects/${proj.id}/sources/note`, { title: "Budget", content: "The budget is 42 lakh." });
    await call("POST", `/api/projects/${proj.id}/sources/note`, { title: "Dates", content: "Launch in March." }).then((r) =>
      call("PATCH", `/api/projects/${proj.id}/sources/${r.json.id}`, { label: "assumption" }),
    );
    const t = await call("POST", "/api/work/tasks", { workspaceId, projectId: proj.id, prompt: "run: cat project/README.md project/Budget.md; echo findings > out.md" });
    const done = await waitStatus(t.json.id, "completed", "failed");
    const out = String(done.events.find((e) => e.kind === "tool_result")?.data.text);
    expect(out).toContain("# Project: Launch");
    expect(out).toMatch(/\| Dates\.md \| Note \| Assumption \|/);
    expect(out).toContain("The budget is 42 lakh.");
    // The agent's own request (the brain's reading of the finished task comes after it).
    const system = JSON.stringify(modelRequests.filter((m) => !textOf(m[0]?.content).startsWith("You keep the shared brain")).at(-1)?.find((m) => m.role === "system"));
    expect(system).toContain('belongs to the project \\"Launch\\"');
    expect(system).toContain("Answer like a ship captain.");
    expect((await call("GET", `/api/work/tasks?workspaceId=${workspaceId}`)).json[0]).toMatchObject({ id: t.json.id, projectName: "Launch", sharedToProject: false });
    expect((await call("GET", `/api/projects/${proj.id}`)).json.tasks.map((x: { id: string }) => x.id)).toEqual([t.json.id]);

    // Results go back to the project as sources; the copies in project/ don't.
    const saved = await call("POST", `/api/work/tasks/${t.json.id}/save-to-project`, { path: "out.md" });
    expect(saved.status).toBe(200);
    expect((await call("POST", `/api/work/tasks/${t.json.id}/save-to-project`, { path: "project/Budget.md" })).status).toBe(400);
    const sources = (await call("GET", `/api/projects/${proj.id}`)).json.sources.map((x: { name: string }) => x.name);
    expect(sources).toEqual(["Budget.md", "Dates.md", "out.md"]);

    // Someone else in the project reads it only once it's shared, and can't change it.
    const maya = { cookie: "" };
    const as = async (method: "GET" | "POST" | "PATCH", path: string, body?: unknown) => {
      const res = await app.inject({ method, url: path, headers: { origin: APP_URL, ...(maya.cookie ? { cookie: maya.cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) }, payload: body !== undefined ? JSON.stringify(body) : undefined });
      const set = res.headers["set-cookie"];
      if (set) maya.cookie = (Array.isArray(set) ? set : [set]).map((c) => c.split(";")[0]).join("; ");
      return { status: res.statusCode, json: (() => { try { return res.json(); } catch { return null; } })() };
    };
    const inv = await call("POST", "/api/admin/invites", { email: "maya@acme.test", workspaces: [{ workspaceId, role: "member" }] });
    await as("POST", `/api/invites/${inv.json.link.split("/invite/")[1]}/accept`, { name: "Maya Member", password: "a-good-password-1" });
    const mayaId = (await as("GET", "/api/me")).json.user.id;
    await call("PUT", `/api/projects/${proj.id}/members`, { userId: mayaId, role: "chat" });
    expect((await as("GET", `/api/work/tasks/${t.json.id}`)).status).toBe(404);
    expect((await call("PATCH", `/api/work/tasks/${t.json.id}`, { sharedToProject: true })).json.sharedToProject).toBe(true);
    const seen = await as("GET", `/api/work/tasks/${t.json.id}`);
    expect(seen.status).toBe(200);
    expect(seen.json).toMatchObject({ own: false, ownerName: "Asha Owner", project: { id: proj.id, canEdit: false } });
    expect((await as("GET", `/api/work/tasks/${t.json.id}/files/content?path=out.md`)).status).toBe(200);
    expect((await as("GET", `/api/projects/${proj.id}`)).json.tasks).toHaveLength(1);
    expect((await as("POST", `/api/work/tasks/${t.json.id}/messages`, { prompt: "hi" })).status).toBe(404);
    expect((await as("POST", `/api/work/tasks/${t.json.id}/cancel`)).status).toBe(404);
    expect((await as("POST", `/api/work/tasks/${t.json.id}/save-to-project`, { path: "out.md" })).status).toBe(403);
    await call("DELETE", `/api/projects/${proj.id}/members/${mayaId}`);
    expect((await as("GET", `/api/work/tasks/${t.json.id}`)).status).toBe(404);
    expect((await call("PATCH", `/api/work/tasks/${taskId}`, { sharedToProject: true })).status).toBe(400);

    // The project picks its connectors: none, then just this one.
    const wiki = (await call("POST", "/api/admin/connectors", { name: "wiki", displayName: "Wiki", url: `${fakeUrl}/mcp`, approveTools: "" })).json;
    expect((await call("PATCH", `/api/projects/${proj.id}`, { connectorIds: ["nope"] })).status).toBe(400);
    await call("PATCH", `/api/projects/${proj.id}`, { connectorIds: [] });
    await waitStatus((await call("POST", "/api/work/tasks", { workspaceId, projectId: proj.id, prompt: "hello" })).json.id, "completed", "failed");
    expect(lastTools.some((x) => x.startsWith("mcp__wiki__"))).toBe(false);
    await call("PATCH", `/api/projects/${proj.id}`, { connectorIds: [wiki.id] });
    const listed = await call("POST", "/api/work/tasks", { workspaceId, projectId: proj.id, prompt: "use mcp__wiki__list_notes {}" });
    const r = await waitStatus(listed.json.id, "completed", "failed");
    expect(lastTools).toContain("mcp__wiki__list_notes");
    expect(r.task.status).toBe("completed");
    await call("PATCH", `/api/admin/connectors/${wiki.id}`, { enabled: false });

    expect(budget.status).toBe(200);
  }, 120_000);

  it("limits tasks working at once across the organization; follow-ups and approvals included", async () => {
    expect((await call("PUT", "/api/admin/work", { maxRunning: 1, maxConcurrentPerUser: 5 })).json.maxRunning).toBe(1);
    const status = async (id: string) => (await getTask(id)).task.status;
    // A finished task stays warm for follow-ups.
    const warm = (await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello warm" })).json.id;
    await waitStatus(warm, "completed");
    // One slot: the second task waits until the first is done.
    const a = (await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: sleep 3; echo first" })).json.id;
    await waitStatus(a, "running");
    const b = (await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: echo second" })).json.id;
    // A follow-up to the warm task waits too, instead of jumping the queue.
    await call("POST", `/api/work/tasks/${warm}/messages`, { prompt: "and again" });
    expect(await status(b)).toBe("queued");
    expect(await status(warm)).toBe("queued");
    await waitStatus(a, "completed");
    await waitStatus(b, "completed");
    const w = await waitStatus(warm, "completed");
    expect(w.task.result).toContain("You said: and again");
    // A task waiting for someone's approval doesn't hold the slot.
    const gated = (await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: rm -f nothing*.txt" })).json.id;
    await waitStatus(gated, "needs_approval");
    const next = (await call("POST", "/api/work/tasks", { workspaceId, prompt: "still moving?" })).json.id;
    expect((await waitStatus(next, "completed", "failed")).task.status).toBe("completed");
    await call("POST", `/api/work/tasks/${gated}/cancel`);
    await call("PUT", "/api/admin/work", { maxRunning: 8, maxConcurrentPerUser: 2 });
  }, 90_000);

  it.runIf(process.getuid?.() === 0)("isolates tasks: own Unix user, no access to other tasks or documents", async () => {
    const other = join(workDir, taskId, "files");
    const t = await call("POST", "/api/work/tasks", { workspaceId, prompt: `run: echo "uid=$(id -u)"; ls ${other}; ls ${storageDir}` });
    const done = await waitStatus(t.json.id, "completed", "failed");
    const out = done.events
      .filter((e) => e.kind === "tool_result")
      .map((e) => String(e.data.text))
      .join("\n");
    // The task runs as its own user: a high, per-task user id, not root's or the server's.
    expect(Number(/uid=(\d+)/.exec(out)?.[1]), out).toBeGreaterThanOrEqual(100000);
    expect(out.match(/permission denied/gi)?.length).toBe(2);
  }, 60_000);

  it("a runtime that can't start fails its task without blocking the next one", async () => {
    process.env.AATMIQ_WORK_ENGINE_CLI = "/nonexistent/work.js";
    const broken = await call("POST", "/api/work/tasks", { workspaceId, prompt: "hello?" });
    const failed = await waitStatus(broken.json.id, "failed", "completed");
    delete process.env.AATMIQ_WORK_ENGINE_CLI;
    expect(failed.task.status).toBe("failed");
    expect(failed.task.error).toMatch(/start|Cannot find module/i);
    const next = await call("POST", "/api/work/tasks", { workspaceId, prompt: "still there?" });
    expect((await waitStatus(next.json.id, "completed", "failed")).task.status).toBe("completed");
  }, 60_000);

  it("guards the internal API and cancels running work", async () => {
    const r = await fetch(`${apiUrl}/api/internal/work/approvals`, { method: "POST", headers: { authorization: "Bearer nope", "content-type": "application/json" }, body: "{}" });
    expect(r.status).toBe(401);

    const t = await call("POST", "/api/work/tasks", { workspaceId, prompt: "run: sleep 20" });
    await waitFor(async () => ((await getTask(t.json.id)).events.some((e) => e.kind === "tool_call") ? true : null));
    await call("POST", `/api/work/tasks/${t.json.id}/cancel`);
    const x = await getTask(t.json.id);
    expect(x.task.status).toBe("cancelled");
    expect(x.live).toBe(false);
    expect((await call("DELETE", `/api/work/tasks/${t.json.id}`)).status).toBe(200);
    expect((await call("GET", `/api/work/tasks/${t.json.id}`)).status).toBe(404);
  }, 60_000);
});
