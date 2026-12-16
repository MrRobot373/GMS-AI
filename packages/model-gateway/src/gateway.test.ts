import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collapseRepeat, completeChat, looping, embed, firstJsonObject, listModels, mockEmbed, modelInfo, openAiBase, streamChat, testProvider, thinkingParams, type FunctionTool } from "./index";

let server: Server;
let base = "";
/** Request bodies sent to /chat/completions, newest last. */
const bodies: Record<string, unknown>[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    // Ollama: a model trained for 262k tokens, loaded with 8k per request.
    if (req.url === "/api/show") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ capabilities: ["completion", "tools", "thinking"], model_info: { "nemotron_h.context_length": 262144 } }));
      return;
    }
    if (req.url === "/api/ps") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ models: [{ name: "nemotron-3-nano:4b", model: "nemotron-3-nano:4b", context_length: 8192 }] }));
      return;
    }
    if (req.url === "/v1/models") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "qwen-test" }] }));
      return;
    }
    if (req.url === "/v1/embeddings") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }], usage: { prompt_tokens: 7 } }));
      return;
    }
    if (req.url === "/v1/chat/completions") {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw) as { tools?: unknown; messages?: { content?: string }[] };
        bodies.push(body);
        res.setHeader("content-type", "text/event-stream");
        const ask = body.messages?.at(-1)?.content;
        if (body.tools && ask === "call-tool") {
          const part = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
          res.write(part({ tool_calls: [{ index: 0, id: "call_1", function: { name: "calculators_run", arguments: '{"calculator_' } }] }));
          res.write(part({ tool_calls: [{ index: 0, function: { arguments: 'id":"ohms-law"}' } }] }));
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 20, completion_tokens: 8 } })}\n\n`);
          res.end("data: [DONE]\n\n");
          return;
        }
        // Ollama behind LiteLLM: the name and the whole arguments again in each chunk.
        if (body.tools && ask === "repeat-tool") {
          const part = (delta: unknown) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
          const call = { index: 0, id: "call_9", function: { name: "run_python", arguments: '{"code":"print(\\"a}b\\")","purpose":"x"}' } };
          res.write(part({ tool_calls: [call] }));
          res.write(part({ tool_calls: [{ ...call, id: undefined }] }));
          res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`);
          res.end("data: [DONE]\n\n");
          return;
        }
        // Thinking first (vLLM's field, then Ollama's), then the answer.
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "Let me see. " } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { reasoning: "Greeting." } }] })}\n\n`);
        const chunks = ["Hel", "lo ", "world"];
        for (const c of chunks) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3 } })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("openai-compatible provider", () => {
  it("streams deltas and reports provider usage", async () => {
    const cfg = { type: "openai_compatible" as const, baseUrl: base };
    const events = [];
    for await (const e of streamChat(cfg, "qwen-test", [{ role: "user", content: "hi" }])) events.push(e);
    const text = events.flatMap((e) => (e.type === "delta" ? [e.text] : [])).join("");
    expect(text).toBe("Hello world");
    expect(events.at(-1)).toEqual({
      type: "done",
      usage: { inputTokens: 11, outputTokens: 3, estimated: false },
      finishReason: "stop",
    });
  });

  it("sends a message's pictures as image_url parts, and only that message's", async () => {
    const cfg = { type: "openai_compatible" as const, baseUrl: base };
    const pic = "data:image/jpeg;base64,AAAA";
    for await (const _ of streamChat(cfg, "qwen-test", [
      { role: "system", content: "rules" },
      { role: "user", content: "what is this?", images: [pic] },
    ]));
    const sent = bodies.at(-1) as { messages: { role: string; content: unknown; images?: unknown }[] };
    expect(sent.messages[0]).toEqual({ role: "system", content: "rules" });
    expect(sent.messages[1]).toEqual({
      role: "user",
      content: [{ type: "text", text: "what is this?" }, { type: "image_url", image_url: { url: pic } }],
    });
  });

  it("keeps the model's thinking apart from its answer", async () => {
    const cfg = { type: "openai_compatible" as const, baseUrl: base };
    const events = [];
    for await (const e of streamChat(cfg, "qwen-test", [{ role: "user", content: "hi" }])) events.push(e);
    expect(events.filter((e) => e.type === "reasoning").map((e) => (e as { text: string }).text)).toEqual(["Let me see. ", "Greeting."]);
    expect((await completeChat(cfg, "qwen-test", [{ role: "user", content: "hi" }])).text).toBe("Hello world");
  });

  it("sends tools and assembles a tool call that arrives in pieces", async () => {
    const cfg = { type: "openai_compatible" as const, baseUrl: base };
    const tools: FunctionTool[] = [{ type: "function", function: { name: "calculators_run", description: "Run", parameters: { type: "object" } } }];
    const events = [];
    for await (const e of streamChat(cfg, "qwen-test", [{ role: "user", content: "call-tool" }], { tools })) events.push(e);
    expect(bodies.at(-1)).toMatchObject({ tools, tool_choice: "auto" });
    expect(events.find((e) => e.type === "tool_calls")).toEqual({
      type: "tool_calls",
      calls: [{ id: "call_1", name: "calculators_run", arguments: '{"calculator_id":"ohms-law"}' }],
    });
    expect(events.at(-1)).toMatchObject({ type: "done", finishReason: "tool_calls" });
  });

  it("keeps one name and one JSON object when a server repeats the whole call in every chunk", async () => {
    const cfg = { type: "openai_compatible" as const, baseUrl: base };
    const tools: FunctionTool[] = [{ type: "function", function: { name: "run_python", description: "Run", parameters: { type: "object" } } }];
    const events = [];
    for await (const e of streamChat(cfg, "qwen-test", [{ role: "user", content: "repeat-tool" }], { tools })) events.push(e);
    const call = (events.find((e) => e.type === "tool_calls") as { calls: { name: string; arguments: string }[] }).calls[0]!;
    expect(call.name).toBe("run_python");
    expect(JSON.parse(call.arguments)).toEqual({ code: 'print("a}b")', purpose: "x" });
  });

  it("repairs joined names and arguments", () => {
    expect(collapseRepeat("run_pythonrun_python")).toBe("run_python");
    expect(collapseRepeat("web_search")).toBe("web_search");
    expect(collapseRepeat("abab")).toBe("abab");
    expect(firstJsonObject('{"a":1}{"a":1}')).toBe('{"a":1}');
    expect(firstJsonObject('{"a":"}{"}{"b":2}')).toBe('{"a":"}{"}');
    expect(firstJsonObject('{"a":1}')).toBe('{"a":1}');
    expect(firstJsonObject("")).toBe("{}");
    expect(firstJsonObject('{"a":')).toBe('{"a":');
  });

  it("asks again without reasoning_effort when a server refuses \"none\"", async () => {
    const seen: Record<string, unknown>[] = [];
    const strict = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        const body = JSON.parse(raw) as Record<string, unknown>;
        seen.push(body);
        if ("reasoning_effort" in body) {
          res.statusCode = 400;
          res.end(JSON.stringify({ error: { message: "reasoning_effort: Input should be 'low', 'medium' or 'high'" } }));
          return;
        }
        res.setHeader("content-type", "text/event-stream");
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`);
        res.end("data: [DONE]\n\n");
      });
    });
    await new Promise<void>((r) => strict.listen(0, "127.0.0.1", () => r()));
    const cfg = { type: "openai_compatible" as const, baseUrl: `http://127.0.0.1:${(strict.address() as AddressInfo).port}/v1` };
    const r = await completeChat(cfg, "qwen-test", [{ role: "user", content: "hi" }], { thinking: false });
    await new Promise<void>((done) => strict.close(() => done()));
    expect(r.text).toBe("ok");
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatchObject({ chat_template_kwargs: { enable_thinking: false } });
    expect(seen[1]).not.toHaveProperty("reasoning_effort");
  });

  it("switches thinking per request: vLLM through the chat template, Ollama by reasoning effort", async () => {
    const vllm = { type: "openai_compatible" as const, baseUrl: base };
    await completeChat(vllm, "qwen-test", [{ role: "user", content: "hi" }], { thinking: false });
    // Off goes both ways: the chat template (vLLM, llama.cpp) and reasoning effort (LiteLLM in front of Ollama).
    expect(bodies.at(-1)).toMatchObject({ chat_template_kwargs: { enable_thinking: false }, reasoning_effort: "none" });
    await completeChat(vllm, "qwen-test", [{ role: "user", content: "hi" }], { thinking: true });
    expect(bodies.at(-1)).toMatchObject({ chat_template_kwargs: { enable_thinking: true } });
    expect(bodies.at(-1)).not.toHaveProperty("reasoning_effort");
    // Left alone, the server's default applies.
    await completeChat(vllm, "qwen-test", [{ role: "user", content: "hi" }]);
    expect(bodies.at(-1)).not.toHaveProperty("chat_template_kwargs");

    const ollama = { type: "ollama" as const, baseUrl: base.replace(/\/v1$/, "") };
    await completeChat(ollama, "nemotron-3-nano:4b", [{ role: "user", content: "hi" }], { thinking: false });
    expect(bodies.at(-1)).toMatchObject({ reasoning_effort: "none" });
    expect(bodies.at(-1)).not.toHaveProperty("chat_template_kwargs");
    expect(thinkingParams(ollama, true)).toEqual({ reasoning_effort: "high" });
    expect(thinkingParams({ type: "mock" }, true)).toEqual({});
  });

  it("reads an Ollama model's abilities, and the context its server gives each request", async () => {
    const ollama = { type: "ollama" as const, baseUrl: base.replace(/\/v1$/, "") };
    expect(await modelInfo(ollama, "nemotron-3-nano:4b")).toEqual({ vision: false, thinking: true, contextLength: 8192 });
    // Not loaded: what it was trained for.
    expect(await modelInfo(ollama, "qwen3:8b")).toEqual({ vision: false, thinking: true, contextLength: 262144 });
  });

  it("lists models and passes the health test", async () => {
    const cfg = { type: "openai_compatible" as const, baseUrl: base };
    expect(await listModels(cfg)).toEqual(["qwen-test"]);
    expect((await testProvider(cfg)).ok).toBe(true);
  });

  it("reports failures without throwing from testProvider", async () => {
    const r = await testProvider({ type: "openai_compatible", baseUrl: "http://127.0.0.1:1/v1" });
    expect(r.ok).toBe(false);
    expect(r.error).toBeTruthy();
  });
});

describe("helpers", () => {
  it("normalizes ollama base urls", () => {
    expect(openAiBase({ type: "ollama", baseUrl: "http://h:11434/" })).toBe("http://h:11434/v1");
  });
  it("mock provider streams a full reply", async () => {
    const r = await completeChat({ type: "mock" }, "aatmiq-demo", [{ role: "user", content: "ping" }]);
    expect(r.text).toContain("ping");
    expect(r.usage.outputTokens).toBeGreaterThan(0);
  });
});

describe("embeddings", () => {
  it("returns vectors in input order with provider usage", async () => {
    const r = await embed({ type: "openai_compatible", baseUrl: base }, "e5", ["a", "b"]);
    expect(r.vectors).toEqual([[1, 0], [0, 1]]);
    expect(r.inputTokens).toBe(7);
  });
  it("mock embeddings are normalized and similar for overlapping text", () => {
    const a = mockEmbed("annual leave policy for employees");
    const b = mockEmbed("how many days of annual leave do employees get");
    const c = mockEmbed("quarterly revenue forecast");
    const dot = (x: number[], y: number[]) => x.reduce((s, v, i) => s + v * y[i]!, 0);
    expect(Math.hypot(...a)).toBeCloseTo(1);
    expect(dot(a, b)).toBeGreaterThan(dot(a, c));
  });
});

describe("a model server that can't be reached", () => {
  it("says so plainly instead of fetch's own words; a stop is still a stop", async () => {
    // Nothing listens on port 9 here: the connection is refused.
    const down = { type: "openai_compatible" as const, baseUrl: "http://127.0.0.1:9/v1", apiKey: "k" };
    const read = async (signal?: AbortSignal) => {
      for await (const _ of streamChat(down, "m", [{ role: "user", content: "hi" }], { signal })) void _;
    };
    await expect(read()).rejects.toMatchObject({ name: "Error", status: 503, message: expect.stringMatching(/^Couldn't reach the model server\./) });
    await expect(completeChat(down, "m", [{ role: "user", content: "hi" }])).rejects.toMatchObject({ status: 503 });
    const stop = new AbortController();
    stop.abort();
    await expect(read(stop.signal)).rejects.not.toMatchObject({ status: 503 });
  });
});

describe("looping", () => {
  it("tells a model stuck repeating itself from one that's writing", () => {
    const prose = Array.from({ length: 120 }, (_, i) => `Sentence ${i} says something new about CAN bit timing and sample points.`).join(" ");
    expect(looping(prose)).toBe(false);
    expect(looping(prose + "x".repeat(600))).toBe(true);
    expect(looping(prose + " ".repeat(600))).toBe(true);
    const stuck = "OK, I'll stop. The worked example says the mask goes in FMR? No. Actually, I recall now: FA1R? No.\n\n";
    expect(looping(prose + stuck.repeat(6))).toBe(true);
    expect(looping(prose + stuck.repeat(2))).toBe(false);
    // A table or a list repeats its shape, not its text.
    expect(looping(prose + Array.from({ length: 40 }, (_, i) => `| row ${i} | ${i * 3} | V |`).join("\n"))).toBe(false);
  });
});
