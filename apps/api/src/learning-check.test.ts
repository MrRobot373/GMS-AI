/**
 * Checked lessons (services/learning.ts, services/learning-check.ts) against a real Postgres
 * (TEST_DATABASE_URL), a fake model server with three tiers (a standard model writes, an advanced
 * one checks) and a fake SearXNG with pages keyed on host: lessons written from web sources and
 * saved with the checker's corrections, issues and sources; a calculation that doesn't come out
 * sent back once; a checker or a search that fails never fails the lesson; "Check this lesson" as
 * a new version, the owner's alone; links only from the provider; the check switched off.
 */
import { courseLesson, eq, isNotNull, or, sql, usageEvent, workspace } from "@aatmiq/db";
import { lessonCheckSchema, lessonSchema, parseModelJson, stripUrls } from "@aatmiq/shared";
import { strFromU8, unzipSync } from "fflate";
import { createServer, type Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { APP_URL, startHarness, type Harness } from "../test/gem-harness";
import { applyLessonChanges, applyLessonEdits, buildVerification, cleanQueries, homePage, rankFor, relevanceWords, researchQueries, runCalcChecks, sourceRank } from "./services/learning-check";
import { keepPoints } from "./services/learning-latest";
import { clearWebSearchCache } from "./services/web-search";
import type { YtDlpRunner } from "./services/youtube";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

describe("lesson checks, without a server", () => {
  it("applies a check's targeted edits: exact text, or the same words spaced differently; one not found is rejected", () => {
    const lesson = lessonSchema.parse(WRITTEN("Edits"));
    const r = applyLessonEdits(lesson, [
      { part: "theory", find: lesson.theory.slice(0, 20), replace: "Corrected opening." },
      { part: "workedExample", find: "I = 4 A", replace: "I = 3 A" },
      { part: "mistake", find: lesson.commonMistakes[0]!.replace(/ /g, "  "), replace: "A corrected mistake." },
      { part: "theory", find: "words that aren't there", replace: "x" },
      { part: "title", find: "Edits", replace: "Renamed" },
    ]);
    expect(r.lesson.theory.startsWith("Corrected opening.")).toBe(true);
    expect(r.lesson.workedExample.answer).toBe("I = 3 A");
    expect(r.lesson.commonMistakes[0]).toBe("A corrected mistake.");
    expect(r.lesson.title).toBe(lesson.title);
    expect(r.rejected).toEqual(["theory", "title"]);
  });

  it("takes links out of prose but leaves code as written: brackets, empty parentheses, indentation", () => {
    const code = ["```python", "import can", "", "try:", "    bus = can.Bus()", "    if rx is None:", "        print(rx.data.hex())", "finally:", "    bus.shutdown()  # see https://evil.example/x", "```"].join("\n");
    const out = stripUrls(`Use python-can (see https://python-can.readthedocs.io).  Then:\n\n${code}\n\nCall \`bus.shutdown()\` at the end; \`x = data.size/2\` is fine.`);
    expect(out).toContain("    bus = can.Bus()\n    if rx is None:\n        print(rx.data.hex())");
    expect(out).toContain("bus.shutdown()  # see \n```");
    expect(out).toContain("`bus.shutdown()`");
    expect(out).toContain("`x = data.size/2`");
    expect(out).not.toMatch(/python-can\.readthedocs|evil\.example/);
    expect(out).toMatch(/^Use python-can /);
    // "\n" written as text, in a reply without real line breaks, is a line break.
    expect(stripUrls("## Theory\\n\\nCAN is a bus.\\n- one")).toBe("## Theory\n\nCAN is a bus.\n- one");
    expect(stripUrls('printf("%d\\n", x);\nline two')).toBe('printf("%d\\n", x);\nline two');
  });

  it("relevance needs whole words (or their plural), and a site's home page is never a source", () => {
    const rank = rankFor(relevanceWords("CAN bus", "Bit timing: segments"));
    expect(rank({ title: "CAN bus bit timing explained", snippet: "", url: "https://www.csselectronics.com/pages/can-bus-intro" })).toBe(0);
    expect(rank({ title: "CAN bus segment lengths", snippet: "", url: "https://example.org/a" })).toBe(0);
    // "can" inside "scan", "bus" inside "business": not about the topic.
    expect(rank({ title: "Scan your business cards", snippet: "", url: "https://example.org/b" })).toBe(-5);
    for (const u of ["https://kvaser.com/", "https://www.keysight.com/us/en/home.html", "https://www.st.com/content/st_com/en.html", "https://github.com/"]) {
      expect(homePage(u)).toBe(true);
      expect(rank({ title: "CAN bus bit timing", snippet: "", url: u })).toBe(-5);
    }
    expect(homePage("https://kvaser.com/can-protocol-tutorial/")).toBe(false);
    expect(homePage("https://example.org/?q=can")).toBe(false);
  });

  it("a check's reply keeps what's valid: a malformed issue or calculation is left out, a long fix is cut", () => {
    const reply = JSON.stringify({
      issues: [{ part: "theory", problem: "x".repeat(5000), fix: "Corrected.", severity: "high", sources: [1, "two"] }, { part: "theory" }],
      changes: {},
      calcChecks: [{ label: "BTR", expression: "2 + 832", claimed: "0x2342" }, { label: "Sum", expression: "1 + 1", claimed: 2 }],
      lesson: { title: "not a lesson" },
    });
    const r = parseModelJson(lessonCheckSchema, reply);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.issues).toHaveLength(1);
    expect(r.value.issues[0]!.problem).toHaveLength(2000);
    expect(r.value.issues[0]!.sources).toEqual([1]);
    expect(r.value.calcChecks).toEqual([{ label: "Sum", expression: "1 + 1", claimed: 2 }]);
    expect(r.value.lesson).toBeUndefined();
  });

  it("builds 2–3 search queries from the topic, the lesson title and its summary", () => {
    const q = researchQueries("Three-phase inverters", "SVPWM: sector identification and dwell times", "How the reference vector's sector picks the active vectors and how long each is applied.");
    expect(q).toEqual([
      "SVPWM sector identification dwell times Three-phase inverters",
      "Three-phase inverters reference vector's sector picks active vectors long each applied",
      "SVPWM sector identification dwell times worked example",
    ]);
    // Nothing twice; the topic isn't repeated when the title has it.
    expect(researchQueries("Ohm's law", "Ohm's law", "Ohm's law")).toEqual(["Ohm's law", "Ohm's law worked example"]);
  });

  it("tidies a model's search queries: no links, quotes or operators, at most 10 words, three, nothing twice", () => {
    const fallback = ["fallback one", "fallback two"];
    expect(
      cleanQueries(
        ['"buck converter" inductor ripple site:ti.com', "https://example.com/x ripple current formula", "Buck converter inductor ripple", "one two three four five six seven eight nine ten eleven twelve", "ok", "fourth one"],
        fallback,
      ),
    ).toEqual(["buck converter inductor ripple", "ripple current formula", "one two three four five six seven eight nine ten"]);
    // Nothing usable (or no list at all): the queries built from the outline.
    expect(cleanQueries(["", "  ", 42], fallback)).toBe(fallback);
    expect(cleanQueries(undefined, fallback)).toBe(fallback);
    // For news, a query about the basics gets the year; one already about what's new keeps its words.
    expect(cleanQueries(["CAN bus protocol basics", "CAN XL new transceivers", "ISO 11898 revision", "CAN FD 2025 trends"], fallback, { recentYear: 2026 })).toEqual([
      "CAN bus protocol basics 2026",
      "CAN XL new transceivers",
      "ISO 11898 revision",
    ]);
  });

  it("ranks sites: standards and universities, then makers' notes and reference sites; forums last", () => {
    expect(sourceRank("https://webstore.iec.ch/en/publication/1")).toBe(3);
    expect(sourceRank("https://ocw.mit.edu/courses/x")).toBe(3);
    expect(sourceRank("https://nptel.ac.in/courses/108")).toBe(3);
    expect(sourceRank("https://www.ti.com/lit/an/slva477b/slva477b.pdf")).toBe(2);
    expect(sourceRank("https://en.wikipedia.org/wiki/Buck_converter")).toBe(1);
    expect(sourceRank("https://blog.example.com/post")).toBe(0);
    expect(sourceRank("https://www.quora.com/How")).toBe(-2);
    expect(sourceRank("not a link")).toBe(0);
    // A look-alike isn't the site.
    expect(sourceRank("https://notti.com/x")).toBe(0);
  });

  it("ranks by relevance first: a trusted site's page on another subject goes below every page on the topic", () => {
    const words = relevanceWords("Buck converter design", "The big picture: chop, smooth, regulate");
    expect(words).toEqual(["buck", "converter", "big", "picture", "chop", "smooth", "regulate"]);
    const rank = rankFor(words);
    expect(rank({ title: "Microbiology - SRMIST", snippet: "Courses in microbiology", url: "https://medical.srmist.edu.in/micro" })).toBe(-5);
    expect(rank({ title: "Basic Calculation of a Buck Converter's Power Stage", snippet: "", url: "https://www.ti.com/lit/an/slva477b.pdf" })).toBe(2);
    expect(rank({ title: "Buck converters explained", snippet: "a blog post", url: "https://blog.example.com/x" })).toBe(0);
    // One shared word isn't enough: deer and a shop named BUCK.
    expect(rank({ title: "3 Ways to Evaluate Rubs to Determine A Buck's Rack Size", snippet: "", url: "https://timberninjaoutdoors.com/rubs" })).toBe(-5);
    expect(rank({ title: "BUCK", snippet: "", url: "https://buck.co/" })).toBe(-5);
    // A topic of one word needs that word.
    expect(rankFor(["resistor"])({ title: "Resistor news", snippet: "", url: "https://news.example.org/r" })).toBe(0);
    // Nothing to go by: the site alone.
    expect(rankFor([])({ title: "Anything", snippet: "", url: "https://www.iec.ch/x" })).toBe(3);
  });

  it("keeps the latest points that cite the sources given, without links, at most six", () => {
    const sources = [1, 2, 3].map((n) => ({ title: `Page ${n}`, url: `https://news.example.org/${n}`, snippet: "", ...(n === 1 ? { published: "2026-03-02" } : {}) }));
    const kept = keepPoints(
      {
        points: [
          { headline: "SiC MOSFETs reach 2 kV", detail: "See https://x.example/y for more.", date: "March 2026", sources: [2, 1, 2] },
          { headline: "Made up", detail: "Cites nothing given.", date: null, sources: [9] },
          { headline: "No sources", detail: "", sources: [] },
          ...[1, 2, 3, 4, 5, 6].map((n) => ({ headline: `Point ${n}`, detail: "d", date: null, sources: [3] })),
        ],
      },
      sources,
    );
    expect(kept.points.map((p) => p.headline)).toEqual(["SiC MOSFETs reach 2 kV", "Point 1", "Point 2", "Point 3", "Point 4", "Point 5"]);
    expect(kept.points[0]).toEqual({ headline: "SiC MOSFETs reach 2 kV", detail: "See for more.", date: "March 2026", sources: [1, 2] });
    expect(kept.sources).toEqual([
      { n: 1, title: "Page 1", url: "https://news.example.org/1", published: "2026-03-02" },
      { n: 2, title: "Page 2", url: "https://news.example.org/2", published: null },
      { n: 3, title: "Page 3", url: "https://news.example.org/3", published: null },
    ]);
  });

  it("works out the calculations: within 0.5 %, or 1e-9 near zero; unreadable ones aren't judged", () => {
    const r = runCalcChecks([
      { label: "a", expression: "12 / 4", claimed: 3.01 },
      { label: "b", expression: "12 / 4", claimed: 3.02 },
      { label: "c", expression: "1 - 1", claimed: 1e-10 },
      { label: "d", expression: "x + 1", claimed: 2 },
      { label: "e", expression: "rand()", claimed: 0.5 },
      { label: "f", expression: "sqrt(2) * 230", claimed: 325.3 },
    ]);
    expect(r.map((x) => x.ok)).toEqual([true, false, true, null, null, true]);
    expect(r[1]).toMatchObject({ computed: 3, claimed: 3.02 });
    expect(r[3]!.computed).toBeNull();
  });

  it("reads a checker's reply leniently, strips links, and keeps only real source numbers", () => {
    const lesson = goodLesson("Ohm's law", "I = 3 A");
    const r = parseModelJson(
      lessonCheckSchema,
      JSON.stringify({
        issues: [{ part: "Equations", problem: "Wrong sign, see https://made-up.example/x", fix: "Fixed.", severity: "critical", sources: [1, 2, 7] }, { part: "banana", problem: "p", fix: "f" }],
        lesson,
        calcChecks: [{ label: "I", expression: "12/4", claimed: "3" }],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.issues[0]).toMatchObject({ part: "equation", severity: "high", problem: "Wrong sign, see" });
    expect(r.value.issues[1]).toMatchObject({ part: "other", severity: "medium", sources: [] });
    expect(r.value.calcChecks[0]!.claimed).toBe(3);
    const v = buildVerification({ research: { sources: [src("a"), src("b")], queries: ["q"], provider: "searxng", note: null }, model: { id: "m", name: "Big" }, issues: r.value.issues, calc: [] });
    expect(v.issues[0]!.sources).toEqual([1, 2]);
    expect(v.status).toBe("corrected");
    expect(v.sources).toEqual([
      { n: 1, title: "a", url: "https://notes.example.org/a" },
      { n: 2, title: "b", url: "https://notes.example.org/b" },
    ]);
    // A missing calcChecks is an empty list, not a failed check.
    expect(parseModelJson(lessonCheckSchema, JSON.stringify({ issues: [], lesson })).ok).toBe(true);
    // Nothing wrong: no issues, no changes.
    const none = parseModelJson(lessonCheckSchema, JSON.stringify({ issues: [] }));
    expect(none.ok && none.value.changes).toEqual({});
    expect(parseModelJson(lessonCheckSchema, JSON.stringify({ issues: "none" })).ok).toBe(false);
  });

  it("applies only the parts a check corrected; a part that doesn't fit, or isn't one, stays as written", () => {
    const lesson = lessonSchema.parse(goodLesson("Ohm's law", "I = 4 A"));
    const r = applyLessonChanges(lesson as never, {
      workedExample: { ...lesson.workedExample, answer: "I = 3 A, see https://made-up.example/x" },
      takeaways: [],
      title: "A new title",
      videoQueries: ["something else"],
    });
    expect(r.lesson.workedExample.answer).toBe("I = 3 A, see");
    expect(r.lesson.takeaways).toEqual(lesson.takeaways);
    expect(r.lesson.title).toBe("Ohm's law");
    expect(r.lesson.videoQueries).toEqual(lesson.videoQueries);
    expect(r.rejected).toEqual(["takeaways", "title", "videoQueries"]);
  });
});

const src = (t: string) => ({ title: t, url: `https://notes.example.org/${t}`, snippet: t });

/** A lesson that passes lessonSchema, with a link the model wrote in its theory. */
function goodLesson(title: string, answer: string, refs = [{ title: "Engineering Circuit Analysis", author: "Hayt, Kemmerly and Durbin", kind: "book" }]) {
  return {
    title,
    objectives: ["Apply Ohm's law with units"],
    prerequisites: [],
    theory: "Ohm's law relates voltage, current and resistance. See https://made-up.example/ohm for more.",
    explanation: "For a linear resistor the current is proportional to the voltage across it, as [this page](http://made-up.example/x) shows.",
    equations: [{ name: "Ohm's law", expression: "V = I·R", symbols: [{ symbol: "V", meaning: "voltage", unit: "V" }], validity: "Linear resistors at constant temperature" }],
    workedExample: { problem: "A 12 V supply drives a 4 Ω resistor. Find the current.", given: ["V = 12 V", "R = 4 Ω"], steps: ["I = V / R = 12 / 4"], answer },
    diagrams: [],
    commonMistakes: ["Mixing up kΩ and Ω"],
    videoQueries: ["ohms law"],
    references: refs,
    takeaways: ["V = I·R for linear resistors"],
  };
}

const WRITTEN = (title: string) => goodLesson(title, "I = 4 A", [
  { title: "Engineering Circuit Analysis", author: "Hayt, Kemmerly and Durbin", kind: "book" },
  { title: "The Imaginary Handbook of Volts", author: "Nobody", kind: "book" },
]);

/** What the checker sends back for each course topic (and round). */
function checkReply(topic: string, round: number, title: string): string {
  const corrected = { ...goodLesson(title, "I = 3 A"), theory: "Ohm's law relates voltage, current and resistance, as https://checker-invented.example/page explains." };
  if (topic.includes("CHECK-FAIL")) return "I looked at the lesson and it seems mostly fine.";
  // Only the corrected parts: a right worked example, and a theory that isn't text (it can't be applied).
  if (topic.includes("CHECK-PARTS"))
    return JSON.stringify({
      issues: [
        { part: "workedExample", problem: "12 V / 4 Ω is 3 A, not 4 A.", fix: "The answer is I = 3 A.", severity: "high", sources: [] },
        { part: "theory", problem: "Too short.", fix: "Expanded.", severity: "low", sources: [] },
      ],
      changes: { workedExample: corrected.workedExample, theory: 42 },
      calcChecks: [{ label: "Answer", expression: "12 / 4", claimed: 3 }],
    });
  if (topic.includes("CHECK-CALC")) {
    if (round === 1) return JSON.stringify({ issues: [], lesson: WRITTEN(title), calcChecks: [{ label: "Answer", expression: "12 / 4", claimed: 4 }] });
    return JSON.stringify({
      issues: [{ part: "workedExample", problem: "12 V / 4 Ω is 3 A, not 4 A.", fix: "The answer is I = 3 A.", severity: "high", sources: [] }],
      lesson: corrected,
      calcChecks: [
        { label: "Answer", expression: "12 / 4", claimed: 3 },
        { label: "Power", expression: "12 * 3", claimed: 40 },
      ],
    });
  }
  return [
    "```json",
    JSON.stringify({
      issues: [
        { part: "workedExample", problem: "12 V / 4 Ω is 3 A, not 4 A.", fix: "The answer is I = 3 A.", severity: "high", sources: [1, 9] },
        { part: "references", problem: "The Imaginary Handbook of Volts can't be found.", fix: "Removed it.", severity: "medium", sources: [] },
      ],
      lesson: corrected,
      calcChecks: [{ label: "Answer", expression: "12 / 4", claimed: 3 }],
    }),
    "```",
  ].join("\n");
}

const page = (path: string) => `<!doctype html><html><body><nav>Menu</nav><main><h1>Page ${path}</h1><p>Text of ${path}: I = V / R, so 12 V across 4 Ω gives 3 A.</p></main></body></html>`;

/** SearXNG at searx.test (/down answers 502); pages at notes.example.org; inner.example.org is private. */
function fakeWeb(stageNow: () => Promise<string | null>) {
  const searches: { q: string; stage: string | null; recent?: boolean }[] = [];
  const pages: string[] = [];
  const results = new Set<string>();
  // Every result is about resistor current, so relevance (rankFor) leaves the order to the sites.
  const result = (u: string, title: string) => (results.add(u), { url: u, title, content: `Snippet for ${title}, about resistor current` });
  const fetchFn = (async (input: RequestInfo | URL) => {
    const u = new URL(String(input));
    if (u.host === "searx.test") {
      if (u.pathname.startsWith("/down")) return new Response("bad gateway", { status: 502 });
      const q = u.searchParams.get("q") ?? "";
      const entry = { q, stage: null as string | null, ...(u.searchParams.get("time_range") === "year" ? { recent: true } : {}) };
      searches.push(entry);
      entry.stage = await stageNow();
      if (/Imaginary/.test(q)) return Response.json({ results: [] });
      if (/Engineering Circuit Analysis/.test(q)) return Response.json({ results: [result("https://books.example.org/hayt", "Engineering Circuit Analysis, 9th edition")] });
      if (/NOTHING-NEW/.test(q)) return Response.json({ results: [] });
      // The check's claim search: a page the lesson's own research didn't find.
      if (/claim-check/.test(q)) return Response.json({ results: [result("https://notes.example.org/claim", "Resistor current ratings")] });
      if (entry.recent)
        return Response.json({
          results: [
            { ...result("https://forum.quora.com/r", "A forum thread"), publishedDate: "2026-05-01" },
            // Off the topic: left out, since three pages on it remain.
            (results.add("https://hunting.example.org/deer"), { url: "https://hunting.example.org/deer", title: "Deer season opens", content: "Antlers and rubs." }),
            { ...result("https://notes.example.org/news", "Resistor news"), publishedDate: "2026-04-10" },
            result("https://www.iec.ch/r", "IEC update"),
          ],
        });
      return Response.json({
        results: [result("https://notes.example.org/r1", "Ohm's law explained"), result("https://notes.example.org/r2", "Resistor basics"), result("https://inner.example.org/x", "Inner notes"), result("https://notes.example.org/r3", "Worked examples")],
      });
    }
    pages.push(u.host + u.pathname);
    if (u.host === "notes.example.org") return new Response(page(u.pathname), { headers: { "content-type": "text/html; charset=utf-8" } });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchFn, searches, pages, results };
}

const DNS: Record<string, string[]> = { "notes.example.org": ["93.184.216.34"], "books.example.org": ["93.184.216.35"], "inner.example.org": ["10.1.2.3"] };
const resolve = async (host: string) => {
  const a = DNS[host];
  if (!a) throw new Error("ENOTFOUND");
  return a;
};

d("checked lessons", () => {
  let h: Harness;
  let server: Server;
  const stageNow = async () => {
    const rows = await h.db.select({ stage: courseLesson.stage }).from(courseLesson).where(or(eq(courseLesson.status, "generating"), isNotNull(courseLesson.stage)));
    return rows[0]?.stage ?? null;
  };
  const web = fakeWeb(stageNow);
  const noYtDlp: YtDlpRunner = async () => ({ code: 127, stdout: "", stderr: "not installed" });
  /** Every request the fake model server got, with the lesson's stage at that moment. */
  const seen: { model: string; kind: "judge" | "outline" | "lesson" | "check" | "queries" | "latest" | "facts" | "claims" | "solve" | "other"; system: string; user: string; messages: { role: string; content: string }[]; stage: string | null }[] = [];
  const ids: Record<string, string> = {};
  let courseId = "";
  /** Every check answers in prose (the check fails), or never answers. */
  let failChecks = false;
  let hangChecks = false;
  /** The writer of "Power in resistors" waits for this (another of the course's lessons is busy). */
  let hold: Promise<void> | null = null;

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", async () => {
        if (req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [] }));
        const body = JSON.parse(raw || "{}");
        const messages: { role: string; content: string }[] = body.messages ?? [];
        const system = messages[0]?.content ?? "";
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(user)?.[1]?.trim() ?? "";
        const kind = system.startsWith("You rate how hard") ? "judge" : system.includes("<<GEM:OUTLINE>>") ? "outline" : system.includes("<<GEM:LESSON>>") ? "lesson" : system.includes("<<GEM:CHECK>>") ? "check" : system.includes("<<GEM:QUERIES>>") ? "queries" : system.includes("<<GEM:LATEST>>") ? "latest" : system.includes("<<GEM:FACTS>>") ? "facts" : system.includes("<<GEM:CLAIMS>>") ? "claims" : system.includes("<<GEM:SOLVE>>") ? "solve" : "other";
        seen.push({ model: body.model, kind, system, user, messages, stage: kind === "lesson" || kind === "check" ? await stageNow() : null });
        if (kind === "check" && hangChecks) return;
        let answer = "";
        if (kind === "judge") answer = "medium";
        else if (kind === "solve") answer = JSON.stringify({ quiz: [], problems: [{ n: 1, values: [{ what: "current", expression: "12 / 4", unit: "A" }], answer: "3 A" }] });
        else if (kind === "claims") answer = JSON.stringify({ queries: ["resistor current claim-check rating"] });
        else if (kind === "queries" && field("Topic").startsWith("NOQ")) answer = "Here are some searches you could try.";
        else if (kind === "queries" && field("Topic").startsWith("LISTQ")) answer = '["resistor colour code", "resistor tolerance values"]';
        else if (kind === "queries" && system.includes("established facts")) answer = JSON.stringify({ queries: [`${field("Topic")} standard`, `${field("Topic")} key values`, `${field("Topic")} misconceptions`] });
        else if (kind === "facts")
          answer = JSON.stringify({
            facts: [
              { fact: "The current through a resistor is I = V / R.", sources: [1] },
              { fact: "Made up: resistors store charge.", sources: [42] },
              { fact: "A resistor's power is P = I² R, see https://made.up/x.", sources: [2, 2] },
            ],
            misconceptions: [{ wrong: "A resistor needs a termination.", right: "A resistor needs no termination.", sources: [3] }],
          });
        else if (kind === "queries" && !field("Lesson")) answer = JSON.stringify({ queries: [`${field("Topic")} latest`, `${field("Topic")} new parts`, `${field("Topic")} standards 2026`] });
        else if (kind === "queries") answer = JSON.stringify({ queries: ["Ohm law resistor current", "resistor power formula typical values", '"resistor" worked example site:x.com'] });
        else if (kind === "latest")
          answer = JSON.stringify({
            points: [
              { headline: "A new thin-film resistor series", detail: "Tighter tolerance, per https://made.up/link.", date: "April 2026", sources: [2] },
              { headline: "An invented one", detail: "Cites a page it wasn't given.", date: null, sources: [7] },
              { headline: "IEC 60115 revised", detail: "The standard was updated.", date: null, sources: [1, 3] },
            ],
          });
        else if (kind === "outline" && field("Topic").startsWith("qwzx")) answer = JSON.stringify({ unclear: "Those are random letters, not a subject." });
        else if (kind === "outline" && /Exactly 3 lessons/.test(system)) {
          // The first try is a lesson short; asked again, it has three.
          const fixed = messages.at(-1)!.content.includes("asked for exactly 3");
          const lessons = [
            { title: "Current in a resistor", summary: "Voltage, current and resistance in a resistor." },
            { title: "Power in resistors", summary: "P = V·I and heating." },
            ...(fixed ? [{ title: "A final project", summary: "A resistor divider, built and measured." }] : []),
          ];
          answer = JSON.stringify({ title: `${field("Topic")} course`, description: "A course on resistors.", prerequisites: [], modules: [{ title: "Basics", summary: "Voltage, current and resistance.", lessons }] });
        } else if (kind === "outline") {
          answer = JSON.stringify({
            title: `${field("Topic")} course`,
            description: "A course on resistors.",
            prerequisites: [],
            modules: [
              {
                title: "Basics",
                summary: "Voltage, current and resistance.",
                lessons: [
                  // No "law" in a title: Auto's rules would take it for a legal question.
                  { title: "Current in a resistor", summary: "Voltage, current and resistance in a resistor." },
                  { title: "Power in resistors", summary: "P = V·I and heating." },
                ],
              },
            ],
          });
        } else if (kind === "lesson") {
          if (hold && field("Lesson") === "Power in resistors") await hold;
          answer = JSON.stringify(WRITTEN(field("Lesson")));
        } else if (kind === "check" && failChecks) answer = "I looked at the lesson and it seems mostly fine.";
        else if (kind === "check") {
          const round = messages.at(-1)!.content.includes("gave different results") ? 2 : 1;
          answer = checkReply(field("Topic"), round, field("Lesson"));
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: answer } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 50 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;

    h = await startHarness({ webSearch: { provider: null, url: null, key: null }, youtubeApiKey: null }, { fetch: web.fetchFn, resolve, ytDlp: noYtDlp });
    const p = await h.call(h.owner, "POST", "/api/admin/providers", { name: "Model server", type: "openai_compatible", baseUrl: base });
    expect(p.status).toBe(200);
    const add = async (key: string, tier: string) =>
      (ids[key] = (await h.call(h.owner, "POST", "/api/admin/models", { providerId: p.json.id, modelKey: key, displayName: key, contextLength: 131072, tier, thinkingSwitch: false, vision: false, sections: ["chat"] })).json.id);
    await add("fast-1", "fast");
    await add("std-1", "standard");
    await add("adv-1", "advanced");
    expect((await h.call(h.owner, "PUT", `/api/admin/workspaces/${h.workspaceId}/models`, { modelIds: [ids["fast-1"], ids["std-1"], ids["adv-1"]], defaultModelId: ids["std-1"] })).status).toBe(200);
    expect((await h.call(h.owner, "PUT", "/api/admin/gem", { webProvider: "searxng", webUrl: "http://searx.test", lessonCheckAuto: true, webImages: "off" })).status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await h?.close();
    await new Promise<void>((r) => server?.close(() => r()));
  });
  afterEach(() => {
    clearWebSearchCache();
    web.searches.length = 0;
    web.pages.length = 0;
  });

  async function newCourse(topic: string) {
    const before = seen.length;
    const r = await h.call(h.alice, "POST", "/api/learning/courses", { workspaceId: h.workspaceId, topic, level: "basic" });
    expect(r.status).toBe(200);
    await h.app.learning.idle();
    const l = await h.call(h.alice, "GET", `/api/learning/courses/${r.json.id}/lessons/0`);
    expect(l.json.status).toBe("ready");
    return { id: r.json.id as string, lesson: l.json, sent: seen.slice(before) };
  }

  it("writes the lesson from web sources, checks it on the Advanced tier and saves the corrections", async () => {
    const { id, lesson: l, sent } = await newCourse("Resistor basics");
    courseId = id;
    // The fast model wrote the searches, the standard model the lesson, the advanced one checked it.
    const writer = sent.find((s) => s.kind === "lesson")!;
    const checker = sent.filter((s) => s.kind === "check");
    const queries = sent.filter((s) => s.kind === "queries" && s.user.includes("Lesson:"));
    expect(queries.map((q) => q.model)).toEqual(["fast-1"]);
    expect(queries[0]!.user).toContain("Lesson: Current in a resistor");
    expect(writer.model).toBe("std-1");
    expect(checker.map((c) => c.model)).toEqual(["adv-1"]);
    expect(sent.filter((s) => s.kind === "other")).toEqual([]);
    // Before the check, the fast model picked the lesson's claims to search; their page went to the checker.
    const claims = sent.filter((s) => s.kind === "claims");
    expect(claims.map((c) => c.model)).toEqual(["fast-1"]);
    expect(claims[0]!.user).toContain("Lesson: Current in a resistor");
    expect(checker[0]!.user).toContain("Resistor current ratings (notes.example.org)");
    expect(checker[0]!.system).toMatch(/don't let a claim stand because it sounds right/);
    expect(checker[0]!.system).toMatch(/must exist on the platform named/);

    // Research: the model's three queries, tidied (no quotes or site: filters), each result once, pages read only at public addresses.
    const research = web.searches.filter((s) => s.stage === "researching").map((s) => s.q);
    // Plus one for the official documentation, which the small model's searches rarely ask for.
    expect(research).toEqual(["Ohm law resistor current", "resistor power formula typical values", "resistor worked example", "Resistor basics Current in a resistor official documentation"]);
    expect(l.verification.queries).toEqual([...research, "resistor current claim-check rating"]);
    expect(l.verification.sources.at(-1)).toMatchObject({ title: "Resistor current ratings", url: "https://notes.example.org/claim" });
    // Read for the key facts, then for the lesson, then for its claims.
    expect([...new Set(web.pages)].sort()).toEqual(["notes.example.org/claim", "notes.example.org/r1", "notes.example.org/r2", "notes.example.org/r3"]);
    expect(writer.user).toContain("<sources>\n[1] Ohm's law explained (notes.example.org)\n# Page /r1\nText of /r1");
    expect(writer.user).toContain("[3] Inner notes (inner.example.org)\nSnippet for Inner notes");
    expect(writer.system).toMatch(/Don't copy their text/);
    expect(writer.system).toMatch(/Write in the language of the course topic/);
    expect(checker[0]!.system).toMatch(/in the lesson's own language/);
    expect(writer.stage).toBe("writing");

    // The checker got the lesson, the numbered sources and a lookup of each reference.
    const c = checker[0]!;
    expect(c.stage).toBe("checking");
    expect(c.user).toContain("<lesson>");
    expect(c.user).toContain('"answer": "I = 4 A"');
    expect(c.user).toContain("[4] Worked examples (notes.example.org)");
    expect(c.user).toContain("Reference 1: Engineering Circuit Analysis, Hayt, Kemmerly and Durbin\n- Engineering Circuit Analysis, 9th edition (books.example.org)");
    expect(c.user).toContain("Reference 2: The Imaginary Handbook of Volts, Nobody\n(nothing found)");
    expect(web.searches.filter((s) => s.stage === "checking").map((s) => s.q)).toEqual(["resistor current claim-check rating", "Engineering Circuit Analysis Hayt, Kemmerly and Durbin", "The Imaginary Handbook of Volts Nobody", "The Imaginary Handbook of Volts Nobody"]); // nothing found is asked once more

    // The corrected lesson is what's saved, with the issues, the arithmetic and the sources.
    expect(l.content.workedExample.answer).toBe("I = 3 A");
    expect(l.content.references.map((r: { title: string }) => r.title)).toEqual(["Engineering Circuit Analysis"]);
    const v = l.verification;
    expect(v).toMatchObject({ status: "corrected", model: "adv-1", modelId: ids["adv-1"], provider: "searxng", researchNote: null, reason: null });
    expect(v.issues).toHaveLength(2);
    // [9] matches no source: only [1] is kept.
    expect(v.issues[0]).toEqual({ part: "workedExample", problem: "12 V / 4 Ω is 3 A, not 4 A.", fix: "The answer is I = 3 A.", severity: "high", sources: [1] });
    expect(v.issues[1]).toMatchObject({ part: "reference", severity: "medium" });
    expect(v.calc).toEqual([{ label: "Answer", expression: "12 / 4", claimed: 3, computed: 3, ok: true }]);
    expect(v.sources.map((s: { n: number }) => s.n)).toEqual([1, 2, 3, 4, 5]);
    expect(Date.now() - Date.parse(v.checkedAt)).toBeLessThan(60_000);
    expect(l.stage).toBeNull();
    expect(l.canCheck).toBe(true);

    // Links: only the provider's, in the sources; none the writer or the checker wrote.
    expect(v.sources.every((s: { url: string }) => web.results.has(s.url))).toBe(true);
    expect(JSON.stringify(l.content)).not.toMatch(/https?:|made-up|checker-invented/);
    expect(l.content.theory).toBe("Ohm's law relates voltage, current and resistance, as explains.");

    // The checker is metered under Learning against the person's budget, like the writer.
    const usage = (await h.db.select().from(usageEvent).where(eq(usageEvent.userId, h.ids.alice))).filter((u) => u.section === "learning");
    expect(usage.filter((u) => u.modelId === ids["adv-1"]).map((u) => u.status)).toEqual(["ok", "ok"]); // its problems solved again, then the check
    expect(usage.filter((u) => u.modelId === ids["std-1"])).toHaveLength(2);
  });

  it("the lesson can be read while it's checked, and a restart in the middle picks the check up again", async () => {
    const [row] = await h.db.select().from(courseLesson).where(eq(courseLesson.courseId, courseId)).orderBy(courseLesson.ordinal);
    await h.db.update(courseLesson).set({ stage: "checking", content: WRITTEN("Current in a resistor") as never, verification: null }).where(eq(courseLesson.id, row!.id));
    const reading = (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}/lessons/0`)).json;
    expect(reading).toMatchObject({ status: "ready", stage: "checking", content: { workedExample: { answer: "I = 4 A" } } });
    // Asked for by hand meanwhile: the one on its way is enough.
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/0/check`)).json).toEqual({ ok: true, status: "checking" });
    const before = seen.length;
    await h.app.learning.recover();
    await h.app.learning.idle();
    const after = (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}/lessons/0`)).json;
    expect(after).toMatchObject({ stage: null, version: row!.version, content: { workedExample: { answer: "I = 3 A" } }, verification: { status: "corrected", proof: { problems: 1, code: [] } } });
    // The checker was given the problems worked again, and not by itself: solved without the lesson's answer.
    const sent = seen.slice(before);
    expect(sent.find((s) => s.kind === "check")!.user).toContain("current: 12 / 4 = 3 A");
    expect(sent.find((s) => s.kind === "solve")!.user).not.toContain("I = 4 A");
  });

  it("a calculation that doesn't come out goes back to the checker once; what's still wrong is recorded", async () => {
    const used = (await h.db.select().from(usageEvent).where(eq(usageEvent.modelId, ids["adv-1"]!))).length;
    const { lesson: l, sent } = await newCourse("CHECK-CALC circuits");
    const checks = sent.filter((s) => s.kind === "check");
    expect(checks).toHaveLength(2);
    expect(checks[1]!.messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(checks[1]!.messages[3]!.content).toContain("- Answer: 12 / 4 = 3, but the lesson says 4.");
    expect(l.content.workedExample.answer).toBe("I = 3 A");
    const v = l.verification;
    expect(v.status).toBe("corrected");
    expect(v.calc).toEqual([
      { label: "Answer", expression: "12 / 4", claimed: 3, computed: 3, ok: true },
      { label: "Power", expression: "12 * 3", claimed: 40, computed: 36, ok: false },
    ]);
    expect(v.issues.at(-1)).toEqual({ part: "other", problem: "Power: 12 * 3 comes to 36, but the lesson says 40.", fix: "Not corrected: check this value before you rely on it.", severity: "high", sources: [], open: true });
    // Both rounds are metered, and the solving before them.
    const usage = (await h.db.select().from(usageEvent).where(eq(usageEvent.modelId, ids["adv-1"]!))).length;
    expect(usage - used).toBe(3);
  });

  it("a checker that fails leaves the lesson ready, as written, and not checked, with the reason", async () => {
    const before = (await h.db.select().from(usageEvent).where(eq(usageEvent.modelId, ids["adv-1"]!))).length;
    const { id, lesson: l } = await newCourse("CHECK-FAIL circuits");
    expect(l.status).toBe("ready");
    expect(l.error).toBeNull();
    expect(l.content.workedExample.answer).toBe("I = 4 A");
    // Its links are stripped all the same.
    expect(JSON.stringify(l.content)).not.toMatch(/https?:|made-up/);
    expect(l.verification).toMatchObject({ status: "not_checked", model: null, issues: [], calc: [] });
    expect(l.verification.reason).toBe("The checking model's reply didn't match the required format twice, so the lesson is shown as written.");
    // The sources found are still listed (the lesson's four, and the claim search's page).
    expect(l.verification.sources).toHaveLength(5);
    const tried = (await h.db.select().from(usageEvent).where(eq(usageEvent.modelId, ids["adv-1"]!))).slice(before);
    expect(tried.map((u) => u.status)).toEqual(["ok", "error", "error"]);
    // In the person's language.
    const res = await h.app.inject({ method: "GET", url: `/api/learning/courses/${id}/lessons/0`, headers: { origin: APP_URL, cookie: `${h.alice.cookie}; aatmiq_lang=hi` } });
    expect(res.json().verification.reason).toBe("जाँचने वाले मॉडल का उत्तर दोनों बार ज़रूरी प्रारूप में नहीं था, इसलिए पाठ जैसा लिखा गया था वैसा ही दिखाया गया है।");
  });

  it("a checker that sends only the parts it corrected: they're applied; one that doesn't fit stays as written and says so", async () => {
    const { lesson: l, sent } = await newCourse("CHECK-PARTS circuits");
    expect(sent.filter((s) => s.kind === "check")).toHaveLength(1);
    expect(sent.find((s) => s.kind === "check")!.system).toMatch(/Make each correction as an edit[\s\S]*Use "changes" only for what an edit can't do/);
    expect(l.content.workedExample.answer).toBe("I = 3 A");
    expect(l.content.theory).toBe(WRITTEN("x").theory.replace(" See https://made-up.example/ohm for more.", " See for more."));
    expect(l.verification.status).toBe("corrected");
    expect(l.verification.issues[0]).toMatchObject({ part: "workedExample", fix: "The answer is I = 3 A." });
    expect(l.verification.issues[0].open).toBeUndefined();
    expect(l.verification.issues[1]).toMatchObject({ part: "theory", open: true, fix: "Not corrected: the correction didn't fit the lesson. Check this part before you rely on it." });
  });

  it("with automatic checks off, a lesson is written from web sources and checked only when someone asks", async () => {
    expect((await h.call(h.owner, "PUT", "/api/admin/gem", { lessonCheckAuto: false })).status).toBe(200);
    const { id, lesson: l, sent } = await newCourse("Resistor colour bands");
    expect(sent.filter((s) => s.kind === "check")).toEqual([]);
    expect(sent.find((s) => s.kind === "lesson")!.user).toContain("<sources>");
    expect(l.content.workedExample.answer).toBe("I = 4 A");
    expect(l.verification).toMatchObject({ status: "not_checked", reason: "Lessons are checked when someone asks: use Check this lesson.", issues: [] });
    expect(l.verification.sources.length).toBeGreaterThan(0);
    expect(l.canCheck).toBe(true);
    // Asked for, it's checked.
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${id}/lessons/0/check`)).status).toBe(200);
    await h.app.learning.idle();
    const checked = (await h.call(h.alice, "GET", `/api/learning/courses/${id}/lessons/0`)).json;
    expect(checked.verification.status).toBe("corrected");
    expect(checked.content.workedExample.answer).toBe("I = 3 A");
    await h.call(h.owner, "PUT", "/api/admin/gem", { lessonCheckAuto: true });
  });

  it("a topic that names nothing to teach is refused, in the person's language; no lesson is written", async () => {
    const r = await h.call(h.alice, "POST", "/api/learning/courses", { workspaceId: h.workspaceId, topic: "qwzx plmk vbnr", level: "basic" });
    await h.app.learning.idle();
    const res = await h.app.inject({ method: "GET", url: `/api/learning/courses/${r.json.id}`, headers: { origin: APP_URL, cookie: `${h.alice.cookie}; aatmiq_lang=hi` } });
    expect(res.json()).toMatchObject({ status: "failed", lessons: [], error: "यह पढ़ाने लायक विषय नहीं लगता। आप क्या सीखना चाहते हैं, कुछ शब्दों में बताएँ, जैसे \"थ्री-फ़ेज़ इंडक्शन मोटर\"।" });
  });

  it("a search that fails still writes and checks the lesson, and says why", async () => {
    await h.call(h.owner, "PUT", "/api/admin/gem", { webUrl: "http://searx.test/down" });
    const { lesson: l, sent } = await newCourse("Resistors with research down");
    expect(sent.find((s) => s.kind === "lesson")!.user).not.toContain("<sources>");
    const check = sent.find((s) => s.kind === "check")!;
    expect(check.user).toContain("There are no web sources for this lesson");
    expect(check.user).toContain("(the search failed)");
    expect(l.verification).toMatchObject({ status: "corrected", sources: [], researchNote: "Web search failed: The search provider answered 502." });
    // No sources: the issue's [1] goes.
    expect(l.verification.issues[0].sources).toEqual([]);
    await h.call(h.owner, "PUT", "/api/admin/gem", { webUrl: "http://searx.test" });
  }, 20_000);

  it("Check this lesson: a new version, videos kept, the owner's alone and counted like a new version", async () => {
    const video = { videoId: "AAAAAAAAAA1", title: "Ohm's law in 10 minutes", channel: "Circuits", durationSeconds: 600 };
    const [v1] = await h.db.select().from(courseLesson).where(eq(courseLesson.courseId, courseId)).orderBy(courseLesson.ordinal);
    await h.db.update(courseLesson).set({ videos: [video], videosNote: null }).where(eq(courseLesson.id, v1!.id));

    for (const who of [h.bob, h.owner]) expect((await h.call(who, "POST", `/api/learning/courses/${courseId}/lessons/0/check`)).status).toBe(404);
    expect((await h.call(null, "POST", `/api/learning/courses/${courseId}/lessons/0/check`)).status).toBe(401);
    // A lesson that hasn't been written can't be checked.
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/1/check`)).status).toBe(400);

    const before = seen.length;
    const r = await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/0/check`);
    expect(r.json).toEqual({ ok: true, status: "generating" });
    await h.app.learning.idle();
    const sent = seen.slice(before);
    // Research (its searches written by the fast model) and a check; nothing rewritten.
    expect(sent.map((s) => s.kind).sort()).toEqual(["check", "claims", "queries", "solve"]);
    expect(sent.find((s) => s.kind === "check")!.stage).toBe("checking");
    expect(web.searches.some((s) => s.stage === "researching")).toBe(true);
    const l = (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}/lessons/0`)).json;
    expect(l.version).toBe(2);
    expect(l.versions.map((x: { version: number; current: boolean }) => [x.version, x.current])).toEqual([
      [1, false],
      [2, true],
    ]);
    // As saved, with the person's rating and the organization's counts (none yet).
    expect(l.videos).toEqual([{ ...video, myRating: null, myReason: null, counts: { up: 0, ok: 0, down: 0 } }]);
    expect(l.verification).toMatchObject({ status: "corrected", model: "adv-1", rechecked: true });
    expect(l.modelId).toBe(ids["adv-1"]);
    // The earlier version is still there as it was (written from its sources, not checked later).
    const v1Check = (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}/lessons/0?version=1`)).json.verification;
    expect(v1Check.status).toBe("corrected");
    expect(v1Check.rechecked).toBeUndefined();

    // It counts against the day's lessons, like writing a new version.
    await h.call(h.owner, "PUT", "/api/admin/gem", { lessonsPerDay: 1 });
    const limited = await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/0/check`);
    expect(limited.status).toBe(429);
    await h.call(h.owner, "PUT", "/api/admin/gem", { lessonsPerDay: 60 });
  });

  it("expert review: submitted, approved by a workspace admin, then the workspace takes it; reports reach the checker", async () => {
    const c = (await h.call(h.alice, "POST", "/api/learning/courses", { workspaceId: h.workspaceId, topic: "Review circuits", level: "basic" })).json;
    await h.app.learning.idle();
    const url = `/api/learning/courses/${c.id}`;
    // Not before every lesson is written; nobody else sees it yet.
    expect((await h.call(h.alice, "POST", `${url}/submit`)).status).toBe(400);
    expect((await h.call(h.bob, "GET", url)).status).toBe(404);
    expect((await h.call(h.owner, "GET", url)).status).toBe(404);
    await h.call(h.alice, "POST", `${url}/generate-all`);
    await h.app.learning.idle();
    const sub = await h.call(h.alice, "POST", `${url}/submit`);
    expect(sub.json.review).toMatchObject({ status: "submitted" });

    // A member can't review it, nor see it; the organization's owner (an admin everywhere) can.
    expect((await h.call(h.bob, "POST", `${url}/review`, { decision: "approve" })).status).toBe(404);
    expect((await h.call(h.alice, "POST", `${url}/review`, { decision: "approve" })).status).toBe(403);
    const queue = (await h.call(h.owner, "GET", `/api/learning/team?workspaceId=${h.workspaceId}`)).json;
    expect(queue.toReview.map((x: { id: string; author: string }) => [x.id, x.author])).toEqual([[c.id, "Alice Engineer"]]);
    expect((await h.call(h.bob, "GET", `/api/learning/team?workspaceId=${h.workspaceId}`)).json.toReview).toEqual([]);
    const asReviewer = (await h.call(h.owner, "GET", url)).json;
    expect([asReviewer.role, asReviewer.canReview, asReviewer.author]).toEqual(["reviewer", true, "Alice Engineer"]);
    // Sending it back needs a note.
    expect((await h.call(h.owner, "POST", `${url}/review`, { decision: "changes" })).status).toBe(400);
    expect((await h.call(h.owner, "POST", `${url}/review`, { decision: "approve" })).json.review).toMatchObject({ status: "approved", reviewerName: expect.any(String) });
    expect((await h.call(h.owner, "POST", `${url}/review`, { decision: "approve" })).status).toBe(400);

    // Shared: Bob takes it, read-only, with his own progress and quiz score.
    const team = (await h.call(h.bob, "GET", `/api/learning/team?workspaceId=${h.workspaceId}`)).json;
    expect(team.shared.map((x: { id: string }) => x.id)).toContain(c.id);
    const lesson = (await h.call(h.bob, "GET", `${url}/lessons/0`)).json;
    expect([lesson.role, lesson.canCheck]).toEqual(["learner", false]);
    for (const path of ["lessons/0/regenerate", "lessons/0/check", "generate-all", "submit", "unshare"]) expect((await h.call(h.bob, "POST", `${url}/${path}`)).status).toBe(404);
    expect((await h.call(h.bob, "DELETE", url)).status).toBe(404);
    expect((await h.call(h.bob, "PUT", `${url}/lessons/0/state`, { completed: true, quiz: { score: 3, total: 5 } })).json).toMatchObject({ quizBest: 3, quizTotal: 5 });
    expect((await h.call(h.bob, "PUT", `${url}/lessons/0/state`, { quiz: { score: 2, total: 5 } })).json).toMatchObject({ quizBest: 3, quizTotal: 5 });
    expect((await h.call(h.bob, "PUT", `${url}/lessons/0/state`, { quiz: { score: 6, total: 5 } })).status).toBe(400);
    // Alice's own progress is hers.
    expect((await h.call(h.alice, "GET", url)).json.lessons[0].completedAt).toBeNull();
    // The library tells her it's shared.
    expect((await h.call(h.alice, "GET", `/api/learning/courses?workspaceId=${h.workspaceId}`)).json.find((x: { id: string }) => x.id === c.id).sharedAt).toEqual(expect.any(String));

    // Bob reports an error; Alice sees it, Bob sees only his own; her next check verifies it.
    expect((await h.call(h.bob, "POST", `${url}/lessons/0/reports`, { text: "no" })).status).toBe(400);
    expect((await h.call(h.bob, "POST", `${url}/lessons/0/reports`, { text: "The power formula should be P = I² R." })).status).toBe(200);
    expect((await h.call(h.alice, "GET", url)).json.lessons[0].reports).toBe(1);
    const mine = (await h.call(h.alice, "GET", `${url}/lessons/0`)).json.reports;
    expect(mine).toMatchObject([{ text: "The power formula should be P = I² R.", by: "Bob Engineer", mine: false, resolvedAt: null }]);
    const before = seen.length;
    await h.call(h.alice, "POST", `${url}/lessons/0/check`);
    await h.app.learning.idle();
    const check = seen.slice(before).find((s) => s.kind === "check")!;
    expect(check.user).toContain("<learner_reports>\n1. The power formula should be P = I² R.\n</learner_reports>");
    expect((await h.call(h.bob, "GET", `${url}/lessons/0`)).json.reports[0].resolvedAt).toEqual(expect.any(String));

    // Unshared: Bob can't open it any more.
    await h.call(h.alice, "POST", `${url}/unshare`);
    expect((await h.call(h.bob, "GET", url)).status).toBe(404);
  });

  it("the person's data export has each lesson version's check", async () => {
    const res = await h.app.inject({ method: "GET", url: "/api/me/export", headers: { origin: APP_URL, cookie: h.alice.cookie } });
    expect(res.statusCode).toBe(200);
    const files = unzipSync(new Uint8Array(res.rawPayload));
    const courses = Object.keys(files).filter((n) => n.startsWith("learning/")).map((n) => JSON.parse(strFromU8(files[n]!)));
    const ohm = courses.find((c) => c.topic === "Resistor basics")!;
    expect(ohm.lessons.filter((l: { verification: unknown }) => l.verification).map((l: { version: number; verification: { status: string } }) => [l.version, l.verification.status])).toEqual([
      [1, "corrected"],
      [2, "corrected"],
    ]);
  });

  it("with the check switched off, lessons are written as before: no search, no check", async () => {
    expect((await h.call(h.owner, "PUT", "/api/admin/gem", { lessonCheck: false })).status).toBe(200);
    const before = seen.length;
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/1/generate`)).status).toBe(200);
    await h.app.learning.idle();
    const l = (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}/lessons/1`)).json;
    expect(l.status).toBe("ready");
    expect(l.verification).toBeNull();
    expect(l.canCheck).toBe(false);
    expect(seen.slice(before).map((s) => s.kind)).toEqual(["judge", "lesson"]);
    expect(seen.at(-1)!.user).not.toContain("<sources>");
    expect(web.searches).toEqual([]);
    // Nor can a lesson be checked by hand.
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/1/check`)).status).toBe(403);
    await h.call(h.owner, "PUT", "/api/admin/gem", { lessonCheck: true });
  });

  it("without a web search provider the lesson is still checked, without sources", async () => {
    await h.call(h.owner, "PUT", "/api/admin/gem", { webProvider: "off" });
    const { lesson: l, sent } = await newCourse("Resistors offline");
    expect(web.searches).toEqual([]);
    expect(sent.filter((s) => s.kind === "check").map((s) => s.model)).toEqual(["adv-1"]);
    expect(l.verification).toMatchObject({ status: "corrected", provider: null, sources: [], researchNote: null });
    expect(sent.find((s) => s.kind === "check")!.user).not.toContain("<reference_lookups>");
    await h.call(h.owner, "PUT", "/api/admin/gem", { webProvider: "searxng" });
  });

  const versionsOf = async (id: string, n: number) => (await h.call(h.alice, "GET", `/api/learning/courses/${id}/lessons/${n}`)).json.versions as { version: number; status: string; current: boolean; error: string | null }[];
  let rechecks = "";

  it("a check that doesn't finish leaves the lesson shown, with its check, and isn't counted against the day", async () => {
    await h.call(h.owner, "PUT", "/api/admin/gem", { coursesPerDay: 50 });
    rechecks = (await newCourse("Resistor rechecks")).id;
    failChecks = true;
    try {
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/check`)).json).toEqual({ ok: true, status: "generating" });
      await h.app.learning.idle();
    } finally {
      failChecks = false;
    }
    const l = (await h.call(h.alice, "GET", `/api/learning/courses/${rechecks}/lessons/0`)).json;
    // Still version 1, with its "Checked · corrections"; the attempt is a failed version that says why.
    expect(l.version).toBe(1);
    expect(l.verification).toMatchObject({ status: "corrected", model: "adv-1" });
    expect(l.versions.map((v: { version: number; status: string; current: boolean }) => [v.version, v.status, v.current])).toEqual([
      [1, "ready", true],
      [2, "failed", false],
    ]);
    expect(l.versions[1].error).toBe("The check didn't finish: the checking model's reply didn't match the required format twice. The lesson shown is unchanged.");
    const [attempt] = await h.db.select().from(courseLesson).where(eq(courseLesson.id, (await h.db.select({ id: courseLesson.id }).from(courseLesson).where(sql`${courseLesson.courseId} = ${rechecks} and ${courseLesson.version} = 2`))[0]!.id));
    expect(attempt!.modelId).toBeNull();
  });

  it("asking twice while another of the course's lessons is being written makes one check, not two", async () => {
    let release!: () => void;
    hold = new Promise<void>((r) => (release = r));
    try {
      // Lesson 2 is being written (and waits); a check of lesson 1 queues behind it.
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/1/generate`)).status).toBe(200);
      const before = seen.length;
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/check`)).json).toEqual({ ok: true, status: "generating" });
      // The new version is there at once, so the page shows it and a second ask finds it busy.
      expect((await versionsOf(rechecks, 0)).filter((v) => v.status === "generating")).toHaveLength(1);
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/check`)).json).toEqual({ ok: true, status: "generating" });
      expect((await versionsOf(rechecks, 0)).filter((v) => v.status === "generating")).toHaveLength(1);
      release();
      await h.app.learning.idle();
      expect(seen.slice(before).filter((s) => s.kind === "check" && s.user.includes("Lesson: Current in a resistor"))).toHaveLength(1);
    } finally {
      release();
      hold = null;
    }
    expect((await versionsOf(rechecks, 0)).map((v) => [v.version, v.status, v.current])).toEqual([
      [1, "ready", false],
      [2, "failed", false],
      [3, "ready", true],
    ]);
  });

  it("a check or a new version uses one of the day's lessons, not two; showing another version uses none", async () => {
    // Everything written before today.
    await h.db.execute(sql`update course_lesson set updated_at = now() - interval '2 days'`);
    await h.call(h.owner, "PUT", "/api/admin/gem", { lessonsPerDay: 2 });
    try {
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/check`)).status).toBe(200);
      await h.app.learning.idle();
      // One lesson today: the version replaced keeps its date, so a second fits.
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/regenerate`)).status).toBe(200);
      await h.app.learning.idle();
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/check`)).status).toBe(429);
      // Showing version 1 again isn't writing one.
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/restore`, { version: 1 })).status).toBe(200);
      await h.call(h.owner, "PUT", "/api/admin/gem", { lessonsPerDay: 3 });
      expect((await h.call(h.alice, "POST", `/api/learning/courses/${rechecks}/lessons/0/check`)).status).toBe(200);
      await h.app.learning.idle();
    } finally {
      await h.call(h.owner, "PUT", "/api/admin/gem", { lessonsPerDay: 60 });
    }
  });

  it("a checker that never answers is given up: the lesson is saved as written, not checked, and says why", async () => {
    h.app.learning.timeouts.check = 300;
    hangChecks = true;
    try {
      const { lesson: l } = await newCourse("Resistor slow checks");
      expect(l).toMatchObject({ status: "ready", stage: null });
      expect(l.content.workedExample.answer).toBe("I = 4 A");
      expect(l.verification).toMatchObject({ status: "not_checked", reason: "The checking model didn't answer in time, so the lesson is shown as written." });
    } finally {
      hangChecks = false;
      h.app.learning.timeouts.check = 10 * 60_000;
    }
  });

  it("with the token allowance used up, a new course, a lesson or a check is refused at once: nothing searched, nothing left failed", async () => {
    const { id } = await newCourse("Resistor budget");
    const before0 = await versionsOf(id, 0);
    await h.db.update(workspace).set({ tokenLimit: 1 }).where(eq(workspace.id, h.workspaceId));
    try {
      web.searches.length = 0;
      const before = seen.length;
      for (const [path, body] of [
        ["/api/learning/courses", { workspaceId: h.workspaceId, topic: "Earthing systems", level: "basic" }],
        [`/api/learning/courses/${id}/lessons/1/generate`, undefined],
        [`/api/learning/courses/${id}/lessons/1/regenerate`, undefined],
        [`/api/learning/courses/${id}/lessons/0/check`, undefined],
        [`/api/learning/courses/${id}/generate-all`, undefined],
      ] as const) {
        const r = await h.call(h.alice, "POST", path, body);
        expect([path, r.status, r.json.error]).toEqual([path, 402, "You've used your token allowance for this period."]);
      }
      await h.app.learning.idle();
      // The lesson is still waiting to be written, the checked one unchanged, and no course was added.
      expect((await h.call(h.alice, "GET", `/api/learning/courses/${id}/lessons/1`)).json.status).toBe("pending");
      expect(await versionsOf(id, 0)).toEqual(before0);
      expect(await h.db.execute(sql`select id from course where topic = 'Earthing systems'`)).toHaveLength(0);
      // No paid search and no model call was made.
      expect(web.searches).toEqual([]);
      expect(seen.slice(before).filter((s) => s.kind === "lesson" || s.kind === "check" || s.kind === "outline")).toEqual([]);
    } finally {
      await h.db.update(workspace).set({ tokenLimit: null }).where(eq(workspace.id, h.workspaceId));
    }
  });

  it("researches the key facts first; the outline, the lessons and the checks are held to them", async () => {
    const { id, sent } = await newCourse("Resistor facts");
    const kinds = sent.filter((s) => s.kind !== "judge").map((s) => s.kind);
    // Searches for the facts, the facts, then the outline from them; then the lesson's own research.
    expect(kinds.slice(0, 3)).toEqual(["queries", "facts", "outline"]);
    expect(sent.find((s) => s.kind === "queries")!.system).toMatch(/established facts/);
    const c = (await h.call(h.alice, "GET", `/api/learning/courses/${id}`)).json;
    // The invented fact (a source it wasn't given) is dropped, links and repeated citations are tidied.
    expect(c.facts.facts).toEqual([
      { fact: "The current through a resistor is I = V / R.", sources: [1] },
      { fact: "A resistor's power is P = I² R, see", sources: [2] },
    ]);
    expect(c.facts.misconceptions).toEqual([{ wrong: "A resistor needs a termination.", right: "A resistor needs no termination.", sources: [3] }]);
    expect(c.facts.sources.length).toBeGreaterThanOrEqual(3);
    // The topic's own documentation first, whatever the small model wrote; then two of its searches.
    expect(c.facts.queries).toEqual(["Resistor facts official documentation specification", "Resistor facts standard", "Resistor facts key values"]);
    for (const k of ["outline", "lesson", "check"] as const) {
      const call = sent.find((s) => s.kind === k)!;
      expect(call.user).toContain("- Wrong: A resistor needs a termination. Right: A resistor needs no termination.");
      // The lessons and checks get the facts; the outline only the misconceptions, so a few pages' facts don't narrow the syllabus.
      if (k === "outline") expect(call.user).not.toContain("<key_facts>");
      else expect(call.user).toContain("<key_facts>\n1. The current through a resistor is I = V / R.");
    }
    expect(sent.find((s) => s.kind === "lesson")!.system).toMatch(/the key facts win/);
  });

  it("the learner's brief and lesson count shape the outline and every lesson", async () => {
    const r = await h.call(h.alice, "POST", "/api/learning/courses", { workspaceId: h.workspaceId, topic: "Resistor networks", level: "full", brief: "Include code examples in C and a final project.", lessons: 3 });
    expect(r.status).toBe(200);
    const before = seen.length;
    await h.app.learning.idle();
    const sent = seen.slice(before);
    const outlines = sent.filter((s) => s.kind === "outline");
    // A count that's off gets one fix.
    expect(outlines).toHaveLength(2);
    expect(outlines[0]!.system).toMatch(/Exactly 3 lessons in all/);
    expect(outlines[0]!.user).toContain("Level: beginner to advanced");
    expect(outlines[0]!.user).toContain("<brief>\nInclude code examples in C and a final project.\n</brief>");
    const c = (await h.call(h.alice, "GET", `/api/learning/courses/${r.json.id}`)).json;
    expect(c.lessons.map((l: { title: string }) => l.title)).toEqual(["Current in a resistor", "Power in resistors", "A final project"]);
    expect([c.brief, c.lessonCount, c.level]).toEqual(["Include code examples in C and a final project.", 3, "full"]);
    const writer = sent.find((s) => s.kind === "lesson")!;
    expect(writer.user).toContain("<brief>\nInclude code examples in C and a final project.");
    expect(writer.system).toMatch(/show the code \(complete, compilable, commented\)/);
    // Fewer than three lessons is not a course.
    expect((await h.call(h.alice, "POST", "/api/learning/courses", { workspaceId: h.workspaceId, topic: "Resistors", level: "basic", lessons: 2 })).status).toBe(400);
  });

  it("falls back to searches built from the outline when the model's are unusable", async () => {
    await h.call(h.owner, "PUT", "/api/admin/gem", { coursesPerDay: 50 });
    const { sent } = await newCourse("NOQ circuits");
    expect(sent.filter((s) => s.kind === "queries" && s.user.includes("Lesson:"))).toHaveLength(1);
    expect(web.searches.filter((s) => s.stage === "researching").map((s) => s.q)).toEqual([...researchQueries("NOQ circuits", "Current in a resistor", "Voltage, current and resistance in a resistor."), "NOQ circuits Current in a resistor official documentation"]);
  });

  it("takes searches a model gives as a bare list", async () => {
    await newCourse("LISTQ resistors");
    expect(web.searches.filter((s) => s.stage === "researching").map((s) => s.q)).toEqual(["resistor colour code", "resistor tolerance values", "LISTQ resistors Current in a resistor official documentation"]);
  });

  it("latest developments: the past year's pages, trusted sites first, and only points that cite them", async () => {
    const before = seen.length;
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/latest`)).json).toEqual({ ok: true, status: "generating" });
    // Someone else's course isn't found.
    expect((await h.call(h.bob, "POST", `/api/learning/courses/${courseId}/latest`)).status).toBe(404);
    await h.app.learning.idle();
    const sent = seen.slice(before).filter((s) => s.kind !== "judge");
    expect(sent.map((s) => s.kind)).toEqual(["queries", "latest"]);
    expect(sent[0]!.model).toBe("fast-1");
    expect(sent[0]!.system).toMatch(/new or revised standards/);
    // Each search asked the provider for the past year only.
    expect(web.searches.map((s) => [s.q, s.recent])).toEqual([
      ["Resistor basics latest", true],
      ["Resistor basics new parts", true],
      ["Resistor basics standards 2026", true],
    ]);
    // The standards body first, the forum last; each with the date the provider gave.
    const asked = sent[1]!;
    expect(asked.user).toContain("[1] IEC update (iec.ch)\n");
    expect(asked.user).toContain("[2] Resistor news (notes.example.org), published 2026-04-10\n");
    expect(asked.user).toContain("[3] A forum thread (forum.quora.com), published 2026-05-01\n");
    expect(asked.system).toMatch(/Only what the sources report/);

    const c = (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}`)).json;
    expect(c.latest).toMatchObject({ status: "ready", error: null, provider: "searxng", queries: ["Resistor basics latest", "Resistor basics new parts", "Resistor basics standards 2026"] });
    // The invented point (a page it wasn't given) is dropped, and the link the model wrote is gone.
    expect(c.latest.points).toEqual([
      { headline: "A new thin-film resistor series", detail: "Tighter tolerance, per", date: "April 2026", sources: [2] },
      { headline: "IEC 60115 revised", detail: "The standard was updated.", date: null, sources: [1, 3] },
    ]);
    expect(c.latest.sources).toEqual([
      { n: 1, title: "IEC update", url: "https://www.iec.ch/r", published: null },
      { n: 2, title: "Resistor news", url: "https://notes.example.org/news", published: "2026-04-10" },
      { n: 3, title: "A forum thread", url: "https://forum.quora.com/r", published: "2026-05-01" },
    ]);
    // Metered under Learning; the course's place in the library doesn't move.
    expect(c.updatedAt).toBe((await h.call(h.alice, "GET", `/api/learning/courses/${courseId}`)).json.updatedAt);

    // Asked again within ten minutes: the same points, nothing searched.
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/latest`)).json).toEqual({ ok: true, status: "ready" });
    await h.app.learning.idle();
    expect(web.searches).toHaveLength(3);
  });

  it("latest developments that find nothing say so; without web search they can't be asked for", async () => {
    const { id } = await newCourse("NOTHING-NEW resistors");
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${id}/latest`)).json).toEqual({ ok: true, status: "generating" });
    await h.app.learning.idle();
    const c = (await h.call(h.alice, "GET", `/api/learning/courses/${id}`)).json;
    expect(c.latest).toMatchObject({ status: "failed", error: "Web search found nothing from the past year on this topic.", points: [], sources: [] });
    // Its key-facts searches found nothing either: the outline was designed without them.
    expect(c.facts).toBeNull();
    expect(c.status).toBe("ready");
    await h.call(h.owner, "PUT", "/api/admin/gem", { webProvider: "off" });
    try {
      const r = await h.call(h.alice, "POST", `/api/learning/courses/${id}/latest`);
      expect([r.status, r.json.error]).toEqual([400, "Web search isn't set up. An admin can choose a provider in Admin → Settings → GEM AI."]);
    } finally {
      await h.call(h.owner, "PUT", "/api/admin/gem", { webProvider: "searxng" });
    }
  }, 20_000);
});
