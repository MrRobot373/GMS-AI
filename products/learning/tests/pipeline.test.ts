/**
 * The course pipeline end to end, against a scripted OpenAI-compatible model server on this machine: a course is
 * designed (with the lesson count asked for, after one correction), its first lesson written and saved, a new version
 * written beside it and the old one restored, progress kept, a reply in the wrong shape repaired once, a nonsense topic
 * refused, and the course exported to Word and Markdown. No web search, so lessons say they come from the model.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

process.env.LEARNING_DATA_DIR = mkdtempSync(join(tmpdir(), "learning-ai-test-"));
process.env.LEARNING_RETRY_MS = "0";

const lesson = (title: string, n: number) => ({
  title,
  objectives: ["Explain the idea", "Calculate the result"],
  prerequisites: ["Ohm's law"],
  theory: `## ${title}\n\nVersion ${n}. ` + "Theory text with $V = IR$. ".repeat(20),
  explanation: "## How it works\n\n" + "A long explanation. ".repeat(30),
  equations: [{ name: "Ohm's law", expression: "V = I R", latex: "V = I R", symbols: [{ symbol: "V", meaning: "voltage", unit: "V" }], validity: "linear resistors at constant temperature" }],
  workedExample: { problem: "A 10 Ω resistor carries 2 A. What is the voltage?", given: ["R = 10 Ω", "I = 2 A"], steps: ["V = I R = 2 A × 10 Ω"], answer: "20 V" },
  diagrams: [],
  commonMistakes: ["Mixing up mA and A"],
  videoQueries: ["ohms law explained"],
  references: [{ title: "The Art of Electronics", author: "Horowitz and Hill", kind: "book" }],
  takeaways: ["V = IR holds for ohmic devices"],
  quiz: [{ question: "V for 1 A through 5 Ω?", options: ["1 V", "5 V", "10 V", "0.2 V"], answer: 1, why: "V = 1 × 5 = 5 V." }],
  exercises: [{ problem: "Find the current through 20 Ω at 10 V.", hint: "I = V / R", solution: "I = 10 / 20 = 0.5 A" }],
});

let server: Server;
let calls: { system: string; user: string }[] = [];
let lessonVersion = 0;
let badOnce = false;

function reply(system: string, user: string, messages: { role: string; content: string }[]) {
  if (system.includes("course designer")) {
    if (/asdfgh/.test(user)) return { unclear: "Random letters." };
    const corrected = messages.some((m) => m.role === "user" && m.content.includes("the learner asked for exactly"));
    const lessons = corrected ? [{ title: "Ohm's law", summary: "V = IR" }, { title: "Power", summary: "P = VI" }, { title: "Series circuits", summary: "R adds" }] : [{ title: "Ohm's law", summary: "V = IR" }, { title: "Power", summary: "P = VI" }];
    return { title: "Resistor basics", description: "Resistors from first principles.", prerequisites: ["Algebra"], modules: [{ title: "Fundamentals", summary: "The basics", lessons }] };
  }
  if (system.includes("engineering teacher")) {
    if (badOnce) {
      badOnce = false;
      return { title: "Broken" }; // wrong shape: the pipeline must ask again
    }
    const title = /Lesson: (.+)/.exec(user)?.[1] ?? "Lesson";
    return lesson(title, ++lessonVersion);
  }
  if (system.includes("web search queries")) return { queries: ["ohms law"] };
  if (system.includes("video picker")) return { picks: [] };
  return {};
}

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const body = JSON.parse(raw || "{}") as { messages: { role: string; content: string }[] };
      const system = body.messages.find((m) => m.role === "system")?.content ?? "";
      const user = body.messages.filter((m) => m.role === "user").at(-1)?.content ?? "";
      calls.push({ system, user });
      const text = JSON.stringify(reply(system, user, body.messages));
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 50 } })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { updateSettings } = await import("@/server/settings");
  updateSettings({ model: { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`, model: "test-model", apiKey: "sk-test-key-1234" }, videos: { source: "off" } });
});

after(() => server.close());

const waitFor = async (check: () => boolean, ms = 15_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
};

describe("a course", () => {
  it("is designed with the lesson count asked for, and its first lesson written and saved", async () => {
    const { runner } = await import("@/server/runner");
    const { getCourse, getLesson } = await import("@/server/queries");
    const id = runner().create({ topic: "Resistors", level: "basic", lessonCount: 3, tags: ["#power", "basics"] });
    await runner().idle();
    const c = getCourse(id)!;
    assert.equal(c.status, "ready");
    assert.equal(c.title, "Resistor basics");
    assert.equal(c.lessonList.length, 3, "the designer was asked once to fix a count that was off");
    assert.deepEqual(c.tags, ["power", "basics"]);
    const l = getLesson(id, 0)!;
    assert.equal(l.status, "ready");
    assert.equal(l.title, "Ohm's law");
    assert.equal(l.content?.workedExample.answer, "20 V");
    assert.equal(l.sources?.provider, null, "no web search: the lesson says it was written from the model");
    assert.equal(getLesson(id, 1)!.status, "pending", "the rest wait until they're opened");
  });

  it("repairs a reply in the wrong shape once, and keeps versions", async () => {
    const { runner } = await import("@/server/runner");
    const { getCourse, getLesson } = await import("@/server/queries");
    const id = runner().create({ topic: "Resistors again", level: "intermediate" });
    await runner().idle();
    badOnce = true;
    runner().lesson(id, 1);
    await runner().idle();
    const second = getLesson(id, 1)!;
    assert.equal(second.status, "ready", "a reply that didn't fit was fed back and fixed");
    const before = getLesson(id, 0)!.content!.theory;
    assert.ok(runner().regenerate(id, 0));
    assert.equal(runner().regenerate(id, 0), false, "one new version at a time");
    await runner().idle();
    const v2 = getLesson(id, 0)!;
    assert.equal(v2.version, 2);
    assert.notEqual(v2.content!.theory, before);
    assert.ok(runner().restore(id, 0, 1));
    assert.equal(getLesson(id, 0)!.content!.theory, before, "the earlier version is shown again");
    assert.equal(getCourse(id)!.lessonList[0]!.versions, 2);
  });

  it("refuses a topic that names nothing to teach", async () => {
    const { runner } = await import("@/server/runner");
    const { getCourse } = await import("@/server/queries");
    const id = runner().create({ topic: "asdfgh jkl", level: "basic" });
    await runner().idle();
    const c = getCourse(id)!;
    assert.equal(c.status, "failed");
    assert.match(c.error ?? "", /doesn't look like a topic/);
  });

  it("exports the written lessons to Word and Markdown", async () => {
    const { runner } = await import("@/server/runner");
    const { courseToDocx, courseToMarkdown, exportable } = await import("@/server/export");
    const id = runner().create({ topic: "Export me", level: "advanced" });
    await runner().idle();
    const c = exportable(id);
    const md = courseToMarkdown(c);
    assert.match(md, /^# Resistor basics/);
    assert.match(md, /## Lesson 1\. Ohm's law/);
    assert.match(md, /\*\*Answer:\*\* 20 V/);
    assert.match(md, /<summary>Answers<\/summary>/);
    const docx = await courseToDocx(c);
    assert.equal(docx.subarray(0, 2).toString(), "PK", "a .docx is a zip");
    assert.ok(docx.length > 5000);
  });
});

describe("settings", () => {
  it("never give a key back: only that one is set and its last four characters", async () => {
    const { publicSettings, modelConfig } = await import("@/server/settings");
    const s = publicSettings();
    assert.deepEqual(s.model.apiKey, { set: true, last4: "1234" });
    assert.ok(!JSON.stringify(s).includes("sk-test-key"));
    assert.equal(modelConfig().apiKey, "sk-test-key-1234", "the engine gets the key, decrypted");
    const { getDb } = await import("@/server/db");
    const row = getDb().prepare("select value from setting where key = 'settings'").get() as { value: string };
    assert.ok(!row.value.includes("sk-test-key"), "stored encrypted");
  });
});

describe("the API's guard", () => {
  it("refuses a change from another site, and a host name that isn't this computer", async () => {
    const { route } = await import("@/server/http");
    const handler = route(() => ({ ok: true }));
    const ctx = { params: Promise.resolve({}) };
    const evil = await handler(new Request("http://localhost:3100/api/settings", { method: "PUT", headers: { host: "localhost:3100", origin: "https://evil.example" } }), ctx);
    assert.equal(evil.status, 403);
    const rebound = await handler(new Request("http://attacker.example:3100/api/settings", { headers: { host: "attacker.example:3100" } }), ctx);
    assert.equal(rebound.status, 403);
    const ok = await handler(new Request("http://localhost:3100/api/settings", { method: "PUT", headers: { host: "localhost:3100", origin: "http://localhost:3100" } }), ctx);
    assert.equal(ok.status, 200);
  });
});

describe("the model server's answers", () => {
  it("are told apart: a refused key says to check the key", async () => {
    const { completeChat, GatewayError } = await import("@/engine/gateway");
    const s = createServer((_req, res) => res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: { message: "Incorrect API key provided" } })));
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    try {
      await assert.rejects(completeChat({ baseUrl: `http://127.0.0.1:${(s.address() as { port: number }).port}/v1`, apiKey: "x", model: "m" }, [{ role: "user", content: "hi" }]), (e: unknown) => e instanceof GatewayError && /refused the API key/.test(e.message));
    } finally {
      s.close();
    }
  });
});

void calls;
void waitFor;
