/**
 * Pictures from the web (services/web-images.ts, lesson-images.ts), against a real Postgres (TEST_DATABASE_URL), a
 * scripted model server and fake sites: only real, big enough pictures from public addresses are candidates; a vision
 * model must say yes to the one shown; addresses come from the search, never from a model; each lands under its heading;
 * a lesson is ready without waiting for them; the owner can remove one for good; unused ones are cleaned up; chat places
 * them by mark; and nothing is searched where the organization keeps lessons or chat off the web.
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { course, courseLesson, eq, message, sql, usageEvent, webImage } from "@aatmiq/db";
import { markdownSections, splitForPicture, splitPictures, withoutPictures } from "@aatmiq/shared";
import { mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../test/gem-harness";
import { applyPlan, lessonSections, picturePlanSchema } from "./services/lesson-images";
import { pictureWait } from "./services/chat-pictures";
import { clearWebSearchCache } from "./services/web-search";
import { byTitle, clearPictureSearches, findCandidates, imageSize, picturesAsText, PictureSearchError, purgeWebImages, saveInFolder, searchCommons, searchProviderImages, usableSize } from "./services/web-images";
import type { YtDlpRunner } from "./services/youtube";

const d = process.env.TEST_DATABASE_URL ? describe : describe.skip;

/** A picture with something in it (a flat one is refused). */
function drawing(w: number, h: number, colour = "#cc3300", type: "png" | "jpeg" | "webp" = "png") {
  const c = createCanvas(w, h);
  const g = c.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, w, h);
  g.fillStyle = colour;
  g.fillRect(w / 4, h / 4, w / 2, h / 2);
  return type === "png" ? c.toBuffer("image/png") : type === "jpeg" ? c.toBuffer("image/jpeg") : c.toBuffer("image/webp");
}

describe("cutting a lesson at its headings", () => {
  const text = "Opening words.\n\n## Classes\n\nA class is a plan.\n\nMore.\n\n```py\n# not a heading\n```\n\n### Objects ##\nAn object is made from it.";
  it("finds headings, not comments in code, and loses nothing", () => {
    const s = markdownSections(text);
    expect(s.map((x) => x.heading)).toEqual([null, "Classes", "Objects"]);
    expect(s.map((x) => x.text).join("\n")).toBe(text);
  });
  it("puts a picture after the first paragraph, or at the end when the section opens with something else", () => {
    expect(splitForPicture("## Classes\n\nA class is a plan.\n\nMore.")).toEqual(["## Classes\n\nA class is a plan.", "\nMore."]);
    for (const t of ["## A\n\n- one\n- two\n\nEnd", "## A\n\n```\ncode\n\nmore\n```", "## A\n\n$$\nx\n$$\n\nEnd", "## A\n\nSteps:\n1. one\n\n2. two", "## A"]) expect(splitForPicture(t)).toEqual([t, ""]);
  });
  it("keeps only real sections, one picture each, in reading order, at most four", () => {
    const sections = lessonSections({ theory: text, explanation: "## Inheritance\n\nA dog is an animal." });
    const p = (section: number) => ({ section, query: "q", shows: "s" });
    const plan = (pictures: object[]) => applyPlan(sections, picturePlanSchema.parse({ pictures }));
    expect(plan([p(4), p(2), p(2), p(9), p(0)]).map((x) => [x.part, x.heading])).toEqual([["theory", "Classes"], ["explanation", "Inheritance"]]);
    // Layouts: an unknown one is one picture, and a comparison needs something to compare with.
    const how = (x: object) => plan([{ ...p(2), ...x }]).map((r) => [r.layout, ...r.queries])[0];
    expect([how({}), how({ layout: "poster" }), how({ layout: "gallery", others: ["b"] }), how({ layout: "compare", others: ["b", "q"] }), how({ layout: "compare" })]).toEqual([["one", "q"], ["one", "q"], ["gallery", "q"], ["compare", "q", "b"], ["one", "q"]]);
  });
});

describe("reading an answer's picture marks", () => {
  it("each layout, forgiving a missing or unknown one", () => {
    const read = (t: string) => splitPictures(t).map((p) => (typeof p === "string" ? p : [p.layout, ...p.queries]));
    expect(read("a [[pictures: gallery | x y]] b [[Picture: z]]")).toEqual(["a ", ["gallery", "x y"], " b ", ["one", "z"]]);
    expect(read("[[pictures: compare | a | b | c | d]]")).toEqual([["compare", "a", "b", "c"]]);
    expect(read("[[pictures: compare | a]]")).toEqual([["one", "a"]]);
    expect(read("[1] and [[x]]\n```\n[[pictures: one | a]]\n```")).toEqual(["[1] and [[x]]\n```\n[[pictures: one | a]]\n```"]);
  });
});

describe("reading a picture's size from its bytes", () => {
  it("PNG, JPEG and WebP; nothing else", () => {
    for (const t of ["png", "jpeg", "webp"] as const) expect(imageSize(drawing(640, 400, "#333333", t))).toEqual({ width: 640, height: 400 });
    for (const t of ["<svg xmlns='http://www.w3.org/2000/svg' width='900' height='900'></svg>", "<!doctype html><title>Access denied</title><p>hotlinking</p>"]) expect(imageSize(Buffer.from(t))).toBeNull();
  });
  it("refuses icons, banners, and pictures too large to decode safely", () => {
    expect([{ width: 640, height: 400 }, { width: 120, height: 120 }, { width: 2000, height: 200 }, { width: 30000, height: 30000 }, null].map(usableSize)).toEqual([true, false, false, false, false]);
  });
});

describe("what each provider returns", () => {
  const asked: { url: string; body: any }[] = [];
  const reply = (json: unknown) => (async (u: RequestInfo | URL, i?: RequestInit) => (asked.push({ url: String(u), body: i?.body ? JSON.parse(String(i.body)) : null }), Response.json(json))) as typeof fetch;
  const img = { imageUrl: "https://a.org/i.png", pageUrl: "https://a.org/p", title: "T", description: "", from: "web" };
  it("SearXNG, Brave, Serper and Tavily, each with safe search where it has one; Ollama has no picture search", async () => {
    const run = (provider: any, json: unknown) => searchProviderImages({ provider, url: "http://searx.test", key: "k", fetch: reply(json) }, "x");
    expect(await run("searxng", { results: [{ img_src: "//a.org/i.png", url: "https://a.org/p", title: "T" }, { img_src: "data:image/png;base64,x", url: "https://a.org/p" }] })).toEqual([img]);
    expect(await run("brave", { results: [{ properties: { url: "https://a.org/i.png" }, url: "https://a.org/p", title: "T" }] })).toEqual([img]);
    expect(await run("serper", { images: [{ imageUrl: "https://a.org/i.png", link: "https://a.org/p", title: "T" }] })).toEqual([img]);
    expect(await run("tavily", { results: [{ url: "https://a.org/p", title: "T", images: [{ url: "https://a.org/i.png", description: "D" }] }] })).toEqual([{ ...img, description: "D" }]);
    expect(asked[0]!.url).toContain("categories=images");
    expect(asked[0]!.url).toContain("safesearch=2");
    expect(asked[1]!.url).toContain("safesearch=strict");
    expect(asked[2]!.body).toMatchObject({ safe: "active" });
    const n = asked.length;
    expect(await run("ollama", {})).toEqual([]);
    expect(asked.length).toBe(n);
  });
  it("one search failing leaves the other's; both failing is a failure", async () => {
    const look = (async () => ({})) as any;
    const half = (async (u: RequestInfo | URL) => (String(u).includes("wikimedia") ? new Response("busy", { status: 429 }) : Response.json({ images: [{ imageUrl: "https://a.org/i.png", link: "https://a.org/p", title: "T" }, { imageUrl: "https://image.shutterstock.com/i.jpg", link: "https://www.shutterstock.com/x", title: "stock" }] }))) as typeof fetch;
    expect(await findCandidates({ search: { provider: "serper", url: null, key: "k", fetch: half, retryDelayMs: 1 }, mode: "web", look }, "x")).toEqual([img]);
    clearPictureSearches();
    const none = (async () => new Response("busy", { status: 400 })) as unknown as typeof fetch;
    await expect(findCandidates({ search: { provider: "serper", url: null, key: "k", fetch: none, retryDelayMs: 1 }, mode: "web", look }, "x")).rejects.toThrow();
  });
});

describe("a busy Wikimedia Commons", () => {
  const busy = { error: { code: "cirrussearch-too-busy-error", info: "Search is currently too busy. Please try again later." } };
  const found = { query: { pages: [{ index: 1, title: "File:M.png", imageinfo: [{ mime: "image/png", url: "https://commons.example/m.png", descriptionurl: "https://commons.wikimedia.org/wiki/File:M.png" }] }] } };
  const answers = (...bodies: object[]) => {
    let n = 0;
    return { deps: { provider: null, url: null, key: null, retryDelayMs: 1, fetch: (async () => Response.json(bodies[Math.min(n++, bodies.length - 1)])) as unknown as typeof fetch }, asked: () => n };
  };
  it("its error inside a 200 answer is asked again, not taken for nothing found", async () => {
    const later = answers(busy, busy, found);
    expect(await searchCommons(later.deps, "motor")).toHaveLength(1);
    const never = answers(busy);
    await expect(searchCommons(never.deps, "motor")).rejects.toThrow(/too-busy/);
    expect([later.asked(), never.asked()]).toEqual([3, 3]);
    // Another error isn't worth asking again; an empty answer is really nothing.
    const wrong = answers({ error: { code: "badvalue" } });
    await expect(searchCommons(wrong.deps, "motor")).rejects.toThrow(/badvalue/);
    expect(wrong.asked()).toBe(1);
    expect(await searchCommons(answers({ batchcomplete: true }).deps, "motor")).toEqual([]);
  });
  it("with nothing from the web either, that's a failed search, also where only Commons is used", async () => {
    await expect(findCandidates({ search: answers(busy).deps, mode: "free", look: null }, "motor")).rejects.toThrow(PictureSearchError);
  });
});

describe("asking the search provider", () => {
  it("one picture search at a time, and the same one once", async () => {
    clearPictureSearches();
    let now = 0;
    let most = 0;
    let asked = 0;
    const fetchFn = (async (u: RequestInfo | URL) => {
      if (String(u).includes("wikimedia")) return Response.json({});
      asked++;
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 10));
      now--;
      return Response.json({ images: [{ imageUrl: "https://a.org/i.png", link: "https://a.org/p", title: "T" }] });
    }) as typeof fetch;
    const o = { search: { provider: "serper" as const, url: null, key: "k", fetch: fetchFn }, mode: "web" as const, look: (async () => ({})) as any };
    const all = await Promise.all(["one", "two", "three", "One"].map((q) => findCandidates(o, q)));
    expect([most, asked, all.map((x) => x.length)]).toEqual([1, 3, [1, 1, 1, 1]]);
  });
});

describe("which results come first", () => {
  const f = (title: string, site: string, n = 0) => ({ imageUrl: `https://${site}/${n}.png`, pageUrl: `https://${site}/p${n}`, title, from: "web" as const });
  it("titles that match the search, whichever engine they came from", () => {
    const found = [f("Object Travel Episode 1", "fan.org"), f("Inheritance in OOP with animals", "a.org"), f("Snowflakes", "b.org"), f("OOP inheritance: animals", "c.org")];
    expect(byTitle(found, "OOP inheritance animals illustration").map((x) => x.pageUrl.slice(8, 13))).toEqual(["a.org", "c.org", "fan.o", "b.org"]);
  });
  it("at most two from one site, three of the web's to one of Commons'", async () => {
    const images = [1, 2, 3, 4].map((n) => f("motor", "same.org", n)).concat(f("motor", "x.org"), f("motor", "y.org")).map((x) => ({ imageUrl: x.imageUrl, link: x.pageUrl, title: x.title }));
    const fetchFn = (async (u: RequestInfo | URL) =>
      String(u).includes("wikimedia")
        ? Response.json({ query: { pages: [{ index: 1, title: "File:M.png", imageinfo: [{ mime: "image/png", url: "https://commons.example/m.png", descriptionurl: "https://commons.wikimedia.org/wiki/File:M.png" }] }] } })
        : Response.json({ images })) as typeof fetch;
    const got = await findCandidates({ search: { provider: "serper", url: null, key: "k", fetch: fetchFn }, mode: "web", look: (async () => ({})) as any }, "motor");
    expect(got.map((c) => c.imageUrl)).toEqual(["https://same.org/1.png", "https://same.org/2.png", "https://x.org/0.png", "https://commons.example/m.png", "https://y.org/0.png"]);
  });
});

describe("saving a picture in a task's folder", () => {
  it("never over a file already there, and never through a link out of the folder", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pic-"));
    expect(await saveInFolder(dir, "Induction Motor: ../../cutaway", Buffer.from("a"))).toBe("images/induction-motor-cutaway.jpg");
    expect(await saveInFolder(dir, "Induction Motor: ../../cutaway", Buffer.from("b"))).toBe("images/induction-motor-cutaway-2.jpg");
    expect(readFileSync(join(dir, "images/induction-motor-cutaway.jpg"), "utf8")).toBe("a");
    const other = mkdtempSync(join(tmpdir(), "pic-"));
    // "junction" on Windows, where a plain link needs administrator rights.
    symlinkSync(dir, join(other, "images"), "junction");
    await expect(saveInFolder(other, "x", Buffer.from("c"))).rejects.toThrow(/plain folder/);
  });
});

d("pictures in lessons and chat", () => {
  let h: Harness;
  let server: Server;
  const noYtDlp: YtDlpRunner = async () => ({ code: 127, stdout: "", stderr: "not installed" });
  let searches: string[] = [];
  let fetched: string[] = [];
  let seen: { kind: string; images: string[]; user: string; tools: string[] }[] = [];
  /** What the scripted model says; tests change it. */
  let plan: object[] = [];
  let picks: number[] = [2];
  let use = true;
  let hold: Promise<void> | null = null;
  let commonsBusy = false;
  let garbled = false;
  let answer = "";
  let chatSystem = "";
  const ids: Record<string, string> = {};
  let courseId = "";

  const files: Record<string, () => Response> = {
    "/tree.png": () => new Response(new Uint8Array(drawing(900, 600)), { headers: { "content-type": "image/png" } }),
    // Says it's a picture; is a page.
    "/fake.png": () => new Response("<!doctype html><p>Hotlinking isn't allowed on this site.</p>", { headers: { "content-type": "image/png" } }),
    "/icon.png": () => new Response(new Uint8Array(drawing(64, 64)), { headers: { "content-type": "image/png" } }),
    "/blueprint.jpg": () => new Response(new Uint8Array(drawing(1600, 1000, "#003366", "jpeg")), { headers: { "content-type": "image/jpeg" } }),
    "/inside.png": () => new Response(null, { status: 302, headers: { location: "https://inner.example.org/secret.png" } }),
  };
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const u = new URL(String(input));
    if (u.host === "searx.test") {
      searches.push(`searx:${u.searchParams.get("categories") ?? "web"}`);
      if (u.searchParams.get("categories") !== "images") return Response.json({ results: [] });
      return Response.json({ results: ["fake.png", "tree.png", "icon.png", "inside.png"].map((f) => ({ img_src: `https://pics.example.org/${f}`, url: `https://pics.example.org/about-${f}`, title: `Picture ${f}` })) });
    }
    if (u.host === "commons.wikimedia.org") {
      searches.push("commons");
      if (commonsBusy) return Response.json({ error: { code: "badvalue" } });
      return Response.json({
        query: {
          pages: [
            {
              index: 1,
              title: "File:Class_blueprint.svg",
              imageinfo: [
                {
                  mime: "image/svg+xml",
                  thumburl: "https://pics.example.org/blueprint.jpg",
                  descriptionurl: "https://commons.wikimedia.org/wiki/File:Class_blueprint.svg",
                  extmetadata: { Artist: { value: '<a href="//x">Asha Rao</a>' }, LicenseShortName: { value: "CC BY-SA 4.0" }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" }, ImageDescription: { value: "A class and two objects made from it" } },
                },
              ],
            },
          ],
        },
      });
    }
    if (u.host.endsWith("example.org")) {
      fetched.push(u.host + u.pathname);
      return files[u.pathname]?.() ?? new Response("no", { status: 404 });
    }
    return fetch(input, init);
  }) as typeof fetch;
  const resolve = async (host: string) => (host === "inner.example.org" ? ["10.0.0.5"] : ["93.184.216.34"]);

  const lesson = (title: string) => ({
    title,
    objectives: ["Tell a class from an object"],
    prerequisites: [],
    theory: "## Classes and objects\n\nA class is a plan. Objects are made from it.\n\nEach object has its own data.",
    explanation: "## Inheritance\n\nA Dog class can extend Animal.\n\n## Practice\n\nTry it.",
    equations: [],
    workedExample: { problem: "Model a dog.", given: [], steps: ["Write Animal", "Extend it"], answer: "class Dog(Animal)" },
    diagrams: [],
    commonMistakes: ["Calling a class an object"],
    videoQueries: [],
    references: [{ title: "Object-Oriented Analysis", kind: "book" }],
    takeaways: ["A class is a plan"],
  });

  beforeAll(async () => {
    server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", async () => {
        if (req.url === "/v1/models") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [] }));
        const body = JSON.parse(raw || "{}");
        const text = (m: any): string => (typeof m?.content === "string" ? m.content : (m?.content ?? []).map((p: any) => p.text ?? "").join(""));
        const system = text(body.messages[0]);
        const last = body.messages.findLast((m: any) => m.role === "user");
        const images = (Array.isArray(last?.content) ? last.content : []).flatMap((p: any) => (p.image_url ? [p.image_url.url] : []));
        const kind = /<<GEM:(\w+)>>/.exec(system)?.[1] ?? (system.startsWith("You rate how hard") ? "judge" : "chat");
        const field = (name: string) => new RegExp(`^${name}: (.+)$`, "m").exec(text(last))?.[1]?.trim() ?? "";
        const tools = (body.tools ?? []).map((t: any) => t.function.name);
        seen.push({ kind, images, user: text(last), tools });
        let out: { text?: string; call?: object } = { text: "" };
        if (kind === "judge") out = { text: "medium" };
        if (kind === "OUTLINE") out = { text: JSON.stringify({ title: "OOP", description: "Objects.", prerequisites: [], modules: [{ title: "Basics", summary: "Start", lessons: ["Classes", "Inheritance", "Interfaces"].map((title) => ({ title, summary: title })) }] }) };
        if (kind === "LESSON") out = { text: JSON.stringify(lesson(field("Lesson"))) };
        if (kind === "PICTURES") {
          await hold;
          out = { text: JSON.stringify({ pictures: plan }) };
        }
        if (kind === "PICTURE_PICK") out = { text: garbled ? "Let me think about" : JSON.stringify({ picks }) };
        if (kind === "PICTURE_CHECK") out = { text: JSON.stringify({ use, problem: "", caption: "Notice the arrows from https://evil.example/x each object to its class.", alt: "One class, two objects" }) };
        if (kind === "PICTURE_GALLERY") {
          await hold;
          out = { text: JSON.stringify({ pictures: [{ n: 2, caption: "The class", alt: "a" }, { n: 1, caption: "The tree", alt: "b" }, { n: 9, caption: "x", alt: "x" }] }) };
        }
        if (kind === "PICTURE_READ") out = { text: JSON.stringify({ picks: [1], caption: "A class and two objects made from it.", alt: "A class and two objects" }) };
        if (kind === "chat") {
          chatSystem = system;
          out = { text: answer };
        }
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: out.call ? { tool_calls: [{ index: 0, id: "c1", type: "function", function: out.call }] } : { content: out.text } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: out.call ? "tool_calls" : "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    h = await startHarness({ webSearch: { provider: null, url: null, key: null } }, { fetch: fetchFn, resolve, ytDlp: noYtDlp });
    const p = await h.call(h.owner, "POST", "/api/admin/providers", { name: "Model server", type: "openai_compatible", baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/v1` });
    for (const [key, vision] of [["blind", false], ["seeing", true]] as const)
      ids[key] = (await h.call(h.owner, "POST", "/api/admin/models", { providerId: p.json.id, modelKey: key, displayName: key, contextLength: 131072, tier: "standard", thinkingSwitch: false, vision, sections: ["chat"] })).json.id;
    await models("blind", "seeing");
  }, 60_000);
  afterAll(async () => {
    await h?.close();
    await new Promise<void>((r) => server?.close(() => r()));
  });
  beforeEach(() => {
    clearWebSearchCache();
    clearPictureSearches();
    searches = [];
    fetched = [];
    seen = [];
    plan = [{ section: 1, query: "class objects blueprint diagram", shows: "a class and objects made from it" }];
    picks = [2];
    use = true;
    hold = null;
    commonsBusy = garbled = false;
  });
  const models = async (...keys: string[]) => expect((await h.call(h.owner, "PUT", `/api/admin/workspaces/${h.workspaceId}/models`, { modelIds: keys.map((k) => ids[k]), defaultModelId: ids[keys[0]!] })).status).toBe(200);
  const settings = async (body: object) => expect((await h.call(h.owner, "PUT", "/api/admin/gem", body)).status).toBe(200);
  const read = async (n = 0) => (await h.call(h.alice, "GET", `/api/learning/courses/${courseId}/lessons/${n}`)).json;
  const again = async (n = 0) => {
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/${n}/images`)).status).toBe(200);
    await h.app.learning.idle();
    return read(n);
  };

  it("without web search, and until an admin chooses, nothing is looked for", async () => {
    expect((await h.call(h.owner, "GET", "/api/admin/gem")).json.webImages).toBe("off");
    courseId = (await h.call(h.alice, "POST", "/api/learning/courses", { workspaceId: h.workspaceId, topic: "Object-oriented programming", level: "basic" })).json.id;
    await h.app.learning.idle();
    expect(await read()).toMatchObject({ status: "ready", images: null, canPicture: false });
    expect(searches).toEqual([]);
    expect((await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/0/images`)).status).toBe(400);
    await settings({ webProvider: "searxng", webUrl: "http://searx.test", lessonCheckAuto: false });
    expect((await h.call(h.owner, "GET", "/api/admin/gem")).json.webImages).toBe("web");
  });

  it("a lesson is ready before its pictures; then a checked one is under its heading, with its credit", async () => {
    let release = () => {};
    hold = new Promise((r) => (release = r));
    await h.call(h.alice, "POST", `/api/learning/courses/${courseId}/lessons/1/generate`);
    let l = await read(1);
    for (let i = 0; i < 100 && l.status !== "ready"; i++) {
      await new Promise((r) => setTimeout(r, 50));
      l = await read(1);
    }
    expect(l).toMatchObject({ status: "ready", images: { status: "finding", items: [] } });
    release();
    await h.app.learning.idle();
    l = await read(1);
    // Of five found, only two are real, big enough pictures at public addresses: the web's (its first was a page), then Commons'.
    expect(l.images).toEqual({
      status: "ready",
      note: null,
      items: [
        expect.objectContaining({
          part: "theory",
          heading: "Classes and objects",
          caption: "Notice the arrows from each object to its class.",
          alt: "One class, two objects",
          pageUrl: "https://commons.wikimedia.org/wiki/File:Class_blueprint.svg",
          site: "commons.wikimedia.org",
          credit: "Asha Rao",
          licence: "CC BY-SA 4.0",
          checked: "seen",
          width: 1280,
          height: 800,
        }),
      ],
    });
    expect(fetched).not.toContain("inner.example.org/secret.png");
    // The vision model was shown pictures: all together, then its pick alone. The other calls had none.
    const looks = seen.filter((s) => s.kind.startsWith("PICTURE_"));
    expect(looks.map((s) => [s.kind, s.images.length])).toEqual([["PICTURE_PICK", 1], ["PICTURE_CHECK", 1]]);
    const sheet = await loadImage(Buffer.from(looks[0]!.images[0]!.split(",")[1]!, "base64"));
    expect([sheet.width, sheet.height]).toEqual([960, 394]);
    // Counted as learning use.
    expect((await h.db.select().from(usageEvent).where(eq(usageEvent.modelId, ids.seeing!))).every((x) => x.section === "learning")).toBe(true);
  });

  it("the app serves its own copy, to signed-in people only", async () => {
    const { id } = (await read(1)).images.items[0];
    const r = await h.app.inject({ method: "GET", url: `/api/images/${id}`, headers: { cookie: h.bob.cookie } });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toBe("image/webp");
    expect(imageSize(r.rawPayload)).toEqual({ width: 1280, height: 800 });
    expect((await h.app.inject({ method: "GET", url: `/api/images/${id}` })).statusCode).toBe(401);
    expect((await h.call(h.bob, "GET", "/api/images/nope")).status).toBe(404);
  });

  it("a picture the check refuses isn't shown, and the lesson says there's none", async () => {
    use = false;
    expect((await again(1)).images).toEqual({ status: "ready", note: "none_found", items: [] });
    picks = [];
    expect((await again(1)).images.items).toEqual([]);
    plan = [];
    expect((await again(1)).images.note).toBe("not_needed");
  });

  it("says when the search or the model failed, instead of that nothing was good enough", async () => {
    commonsBusy = true;
    await settings({ webImages: "free" });
    expect((await again(1)).images).toEqual({ status: "ready", note: "search_failed", items: [] });
    commonsBusy = false;
    await settings({ webImages: "web" });
    garbled = true;
    expect((await again(1)).images).toEqual({ status: "ready", note: "model_failed", items: [] });
    garbled = false;
    // A model too busy to plan is asked twice more.
    seen = [];
    const { images } = h.app.learning.timeouts;
    h.app.learning.timeouts.images = 200;
    let free = () => {};
    hold = new Promise((r) => (free = r));
    try {
      expect((await again(1)).images).toEqual({ status: "ready", note: "model_failed", items: [] });
    } finally {
      free();
      h.app.learning.timeouts.images = images;
    }
    expect(seen.filter((s) => s.kind === "PICTURES")).toHaveLength(3);
  });

  it("the same picture is used once in a lesson; one the owner removes isn't offered again", async () => {
    plan = [1, 2].map((section) => ({ section, query: "q", shows: "s" }));
    picks = [1];
    const l = await again(1);
    expect(l.images.items.map((i: any) => [i.heading, i.site])).toEqual([["Classes and objects", "pics.example.org"], ["Inheritance", "commons.wikimedia.org"]]);
    const path = `/api/learning/courses/${courseId}/lessons/1/images/${l.images.items[0].id}`;
    expect((await h.call(h.bob, "DELETE", path)).status).toBe(404);
    expect((await h.call(h.alice, "DELETE", path)).status).toBe(200);
    expect((await read(1)).images.items).toHaveLength(1);
    expect((await again(1)).images.items.map((i: any) => i.site)).toEqual(["commons.wikimedia.org"]);
  });

  it("a gallery and a comparison are kept together, and one picture of them can be removed", async () => {
    plan = [{ section: 1, layout: "gallery", query: "OOP illustration", shows: "classes" }];
    let l = await again(2 - 1);
    // The picture its owner removed earlier isn't in the gallery either.
    // Each one was looked at alone too, and has the caption of that look.
    expect(l.images.items.map((i: any) => [i.layout, i.group, i.caption])).toEqual([["gallery", "0", expect.stringMatching(/^Notice the arrows/)]]);
    await h.db.update(courseLesson).set({ images: null }).where(eq(courseLesson.id, l.id));
    l = await again(1);
    expect(l.images.items.map((i: any) => [i.layout, i.group])).toEqual([["gallery", "0"], ["gallery", "0"]]);
    plan = [{ section: 2, layout: "compare", query: "class", others: ["object"], shows: "both" }];
    picks = [1];
    l = await again(1);
    expect(l.images.items.map((i: any) => [i.layout, i.heading])).toEqual([["compare", "Inheritance"], ["compare", "Inheritance"]]);
    expect(seen.filter((s) => s.kind === "PICTURE_CHECK" && s.user.includes("This one")).map((s) => /This one: (\w+)/.exec(s.user)?.[1])).toEqual(["class", "object"]);
    expect((await h.call(h.alice, "DELETE", `/api/learning/courses/${courseId}/lessons/1/images/${l.images.items[0].id}`)).status).toBe(200);
    expect((await read(1)).images.items).toHaveLength(1);
  });

  it("finding pictures doesn't count as a lesson written today, and a check keeps them", async () => {
    const [row] = await h.db.select().from(courseLesson).where(eq(courseLesson.courseId, courseId)).orderBy(courseLesson.ordinal);
    const old = new Date(Date.now() - 5 * 86_400_000);
    await h.db.update(courseLesson).set({ updatedAt: old }).where(eq(courseLesson.id, row!.id));
    const l = await again(0);
    expect(l.images.items).toHaveLength(1);
    expect((await h.db.select().from(courseLesson).where(eq(courseLesson.id, row!.id)))[0]!.updatedAt).toEqual(old);
  });

  it("without a vision model, only Commons pictures, chosen by description, and said so", async () => {
    await models("blind");
    const l = await again(0);
    expect(l.images.items).toEqual([expect.objectContaining({ checked: "described", site: "commons.wikimedia.org", caption: "A class and two objects made from it." })]);
    expect(searches).toEqual(["commons"]);
    expect(seen.every((s) => !s.images.length)).toBe(true);
    await models("blind", "seeing");
  });

  it("freely licensed only: the search provider isn't asked", async () => {
    await settings({ webImages: "free" });
    picks = [1];
    expect((await again(0)).images.items[0]).toMatchObject({ licence: "CC BY-SA 4.0", checked: "seen" });
    expect(searches).toEqual(["commons"]);
    await settings({ webImages: "web" });
  });

  it("looked for again after a restart", async () => {
    const l = await read(0);
    await h.db.update(courseLesson).set({ images: { status: "finding", items: [] } }).where(eq(courseLesson.id, l.id));
    await h.app.learning.recover();
    await h.app.learning.idle();
    expect((await read(0)).images).toMatchObject({ status: "ready", items: [{ part: "theory" }] });
  });

  const chat = async (content: string) => {
    const chatId = (await h.call(h.alice, "POST", "/api/chats", { workspaceId: h.workspaceId, modelId: ids.blind })).json.id as string;
    const r = await h.call(h.alice, "POST", `/api/chats/${chatId}/messages`, { content, modelId: ids.blind });
    const events = [...r.body.matchAll(/event: (\w+)\ndata: (.*)\n/g)].map((m) => ({ event: m[1]!, data: JSON.parse(m[2]!) }));
    const [saved] = (await h.db.select().from(message).where(eq(message.chatId, chatId))).filter((m) => m.role === "assistant");
    return { chatId, events, saved: saved! };
  };

  const ONE = "[[pictures: one | class objects illustration]]";
  const GALLERY = "[[pictures: gallery | OOP classes illustration]]";

  it("chat places pictures where the answer asks; words never wait; a mark in code is only text", async () => {
    answer = `A class is a plan.\n\n${ONE}\n\nObjects follow it.\n\n\`\`\`\n[[pictures: one | in code]]\n\`\`\``;
    const { chatId, events, saved } = await chat("What is a class?");
    expect(chatSystem).toContain("[[pictures: gallery |");
    const order = events.map((e) => e.event).filter((e) => ["delta", "pictures", "done"].includes(e));
    expect(order.at(0)).toBe("delta");
    expect(order.slice(-2)).toEqual(["pictures", "done"]);
    expect(events.find((e) => e.event === "pictures")!.data).toMatchObject({ mark: ONE, group: { layout: "one", items: [{ checked: "seen" }] } });
    expect(saved.content).toBe(answer);
    expect(saved.images).toEqual([{ mark: ONE, layout: "one", items: [expect.objectContaining({ site: "commons.wikimedia.org" })] }]);
    // The checker sees the question and the words before the mark.
    expect(seen.find((s) => s.kind === "PICTURE_PICK")!.user).toMatch(/What is a class\?[\s\S]*A class is a plan\./);
    expect((await h.db.select().from(usageEvent).where(eq(usageEvent.modelId, ids.seeing!))).some((x) => x.section === "chat")).toBe(true);
    expect((await h.call(h.alice, "GET", `/api/chats/${chatId}/export?format=md`)).body).toContain("Picture: Notice the arrows");
    // The next answer in the chat brings another picture, and isn't shown the old mark.
    const r = await h.call(h.alice, "POST", `/api/chats/${chatId}/messages`, { content: "And objects?", parentId: saved.id, modelId: ids.blind });
    expect(r.status).toBe(200);
    expect(seen.findLast((s) => s.kind === "PICTURE_PICK")).toBeTruthy();
    const all = (await h.db.select().from(message).where(eq(message.chatId, chatId))).flatMap((m) => m.images ?? []).flatMap((g) => g.items.map((i) => i.id));
    expect(new Set(all).size).toBe(all.length);
  });

  it("a gallery in one look, only real candidates, and two places never show the same picture", async () => {
    answer = `Overview.\n\n${GALLERY}\n\n## Detail\n\n[[pictures: side | class blueprint]]\nMore.`;
    const { saved } = await chat("Show me OOP");
    expect(saved.images![0]).toMatchObject({ mark: GALLERY, layout: "gallery" });
    const shown = saved.images!.flatMap((g) => g.items.map((i) => i.id));
    expect(shown.length).toBe(2);
    expect(new Set(shown).size).toBe(2);
    expect(seen.filter((s) => s.kind === "PICTURE_GALLERY")).toHaveLength(1);
  });

  it("nothing good enough, or too slow: the mark goes and the words stay", async () => {
    use = false;
    answer = `Before.\n\n${ONE}\n\nAfter.`;
    expect((await chat("What is a class?")).saved).toMatchObject({ content: "Before.\n\nAfter.", images: null });
    use = true;
    let release = () => {};
    hold = new Promise((r) => (release = r));
    const wait = pictureWait.ms;
    pictureWait.ms = 300;
    answer = `Before.\n\n${GALLERY}\n\nAfter.`;
    expect((await chat("What is a class?")).saved).toMatchObject({ content: "Before.\n\nAfter.", images: null });
    pictureWait.ms = wait;
    release();
  });

  it("where web search in chat or pictures are off, the model isn't told and marks aren't searched", async () => {
    answer = `Words. ${ONE}`;
    for (const off of [{ chatWebSearch: false }, { chatWebSearch: true, webImages: "off" }]) {
      await settings(off);
      expect((await chat("What is a class?")).saved).toMatchObject({ content: "Words. ", images: null });
      expect(chatSystem).not.toContain("[[pictures:");
    }
    expect(searches).toEqual([]);
    await settings({ webImages: "web" });
    // Kept for housekeeping below.
    answer = `Words.\n\n${ONE}`;
    await chat("What is a class?");
  });

  it("housekeeping removes only what nothing shows, a day after it was last used", async () => {
    await h.db.execute(sql`update web_image set used_at = now() - interval '2 days'`);
    const before = await h.db.select().from(webImage);
    const used = new Set([...(await h.db.select().from(courseLesson)).flatMap((l) => l.images?.items ?? []), ...(await h.db.select().from(message)).flatMap((m) => m.images ?? []).flatMap((g) => g.items)].map((i) => i.id));
    expect(used.size).toBeGreaterThan(0);
    expect(await purgeWebImages(h.db, h.storage)).toBe(before.length - used.size);
    await h.db.delete(course).where(eq(course.id, courseId));
    await h.db.delete(message);
    // Just used again (a lesson being made right now): kept.
    const [keep] = await h.db.update(webImage).set({ usedAt: new Date() }).where(eq(webImage.id, [...used][0]!)).returning();
    expect(await purgeWebImages(h.db, h.storage)).toBe(used.size - 1);
    expect((await h.db.select().from(webImage)).map((x) => x.id)).toEqual([keep!.id]);
    expect((await h.storage.get(keep!.storageKey)).length).toBeGreaterThan(0);
  });

  it("an answer as plain text says what its pictures show", () => {
    const group = { mark: ONE, layout: "one" as const, items: [{ caption: "Two *objects*", pageUrl: "https://a.org/p" } as any] };
    expect(picturesAsText(`A\n\n${ONE}\n\n${GALLERY}`, [group])).toBe("A\n\n*Picture: Two objects* (https://a.org/p)\n\n");
    expect(withoutPictures(`A\n\n${ONE}\n\nB`)).toBe("A\n\nB");
  });
});
