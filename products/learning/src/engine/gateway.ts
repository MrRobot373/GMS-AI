/**
 * The connection to the person's model: any OpenAI-compatible chat server (OpenAI, OpenRouter, Groq, DeepSeek, Together,
 * Mistral, a local Ollama, vLLM, LM Studio or LiteLLM). Replies are streamed, so a model stuck repeating itself is
 * stopped at once instead of running to its token limit, and a server that refuses a request field some models don't
 * take (max_tokens, temperature) is asked again without it.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ModelConfig {
  /** Ends in /v1 for most servers, e.g. https://api.openai.com/v1 or http://localhost:11434/v1. */
  baseUrl: string;
  /** Empty for a local server that needs none. */
  apiKey: string;
  model: string;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** true when the server did not report usage and it was estimated. */
  estimated: boolean;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    public readonly status = 502,
  ) {
    super(message);
  }
}

const trimSlash = (s: string) => s.replace(/\/+$/, "");

/** Rough token count when the server doesn't report one (about 4 characters a token). */
const estimate = (messages: ChatMessage[], output: string): Usage => ({
  inputTokens: Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4),
  outputTokens: Math.ceil(output.length / 4),
  estimated: true,
});

/** The `data:` payloads of a server-sent-events body. */
async function* parseSse(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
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

/**
 * Whether a model is stuck repeating itself at the end of what it has written: one character hundreds of times over,
 * or the same passage (up to 2,500 characters) three times in a row. Seen in practice: a reasoning model's thinking
 * running to 67,000 characters of "xxxx…" before the reply was ever written.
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

/** A short, plain reason from a server's error reply. */
function serverReason(status: number, body: string): string {
  let detail = body;
  try {
    const j = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    detail = (typeof j.error === "string" ? j.error : j.error?.message) ?? j.message ?? body;
  } catch {
    /* plain text */
  }
  detail = detail.replace(/\s+/g, " ").trim().slice(0, 300);
  if (status === 401 || status === 403) return `The model server refused the API key (${status}). Check the key in Settings.${detail ? ` It said: ${detail}` : ""}`;
  if (status === 404) return `The model server doesn't know that model or address (404). Check the address and the model name in Settings.${detail ? ` It said: ${detail}` : ""}`;
  if (status === 429) return `The model server is rate-limiting this key (429). Wait a minute, or check your plan's limits.${detail ? ` It said: ${detail}` : ""}`;
  return `The model server returned ${status}.${detail ? ` It said: ${detail}` : ""}`;
}

export interface CompleteOptions {
  maxTokens?: number;
  temperature?: number;
  /** Extra request fields (for example frequency_penalty). */
  extraBody?: Record<string, unknown>;
  signal?: AbortSignal;
  /** Give the reply up as soon as it (or its reasoning) gets stuck repeating itself. */
  stopOnLoop?: boolean;
}

/**
 * One chat call, streamed and collected. `looped`: given up because it was repeating itself. Throws GatewayError with
 * a reason a person can act on (wrong key, unknown model, rate limit).
 */
export async function completeChat(cfg: ModelConfig, messages: ChatMessage[], opts: CompleteOptions = {}): Promise<{ text: string; reasoning: string; usage: Usage; looped?: boolean }> {
  if (!cfg.baseUrl || !cfg.model) throw new GatewayError("No model is set up yet. Open Settings and add your model server.", 400);
  const body: Record<string, unknown> = {
    model: cfg.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    ...(opts.temperature !== undefined && { temperature: opts.temperature }),
    ...(opts.maxTokens !== undefined && { max_tokens: opts.maxTokens }),
    ...opts.extraBody,
  };
  const stop = new AbortController();
  const signal = opts.signal ? AbortSignal.any([opts.signal, stop.signal]) : stop.signal;
  const post = (b: Record<string, unknown>) =>
    fetch(`${trimSlash(cfg.baseUrl)}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify(b),
      signal,
    }).catch((e: unknown) => {
      if (signal.aborted) throw e;
      throw new GatewayError(`Couldn't reach the model server at ${cfg.baseUrl}: ${e instanceof Error ? e.message : String(e)}`, 503);
    });
  let res = await post(body);
  // Some models take max_completion_tokens instead of max_tokens, or no temperature: ask again without what was refused.
  for (let tries = 0; res.status === 400 && tries < 2; tries++) {
    const text = await res.clone().text().catch(() => "");
    if (/max_tokens/i.test(text) && "max_tokens" in body) {
      body.max_completion_tokens = body.max_tokens;
      delete body.max_tokens;
    } else if (/temperature/i.test(text) && "temperature" in body) delete body.temperature;
    else if (/stream_options/i.test(text) && "stream_options" in body) delete body.stream_options;
    else break;
    res = await post(body);
  }
  if (!res.ok || !res.body) throw new GatewayError(serverReason(res.status, await res.text().catch(() => "")), res.status === 429 ? 429 : res.status >= 500 ? 502 : 400);

  let text = "";
  let reasoning = "";
  let usage: Usage | null = null;
  let checkedAt = 0;
  try {
    for await (const data of parseSse(res.body)) {
      let json: { choices?: { delta?: { content?: string | null; reasoning_content?: string | null; reasoning?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } | null };
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      const delta = json.choices?.[0]?.delta;
      // Reasoning models send their thinking apart from the answer (reasoning_content, or reasoning).
      const thought = delta?.reasoning_content ?? delta?.reasoning;
      if (thought) reasoning += thought;
      if (delta?.content) text += delta.content;
      if (json.usage && typeof json.usage.prompt_tokens === "number") usage = { inputTokens: json.usage.prompt_tokens, outputTokens: json.usage.completion_tokens ?? 0, estimated: false };
      const n = text.length + reasoning.length;
      if (opts.stopOnLoop && n - checkedAt >= 2000) {
        checkedAt = n;
        if (looping(reasoning) || looping(text)) {
          stop.abort();
          return { text, reasoning, usage: estimate(messages, reasoning + text), looped: true };
        }
      }
    }
  } catch (e) {
    if (!stop.signal.aborted) throw e;
  }
  return { text, reasoning, usage: usage ?? estimate(messages, text) };
}

/** Settings → Test: one tiny call, so a wrong address, key or model name is found before a course is started. */
export async function testModel(cfg: ModelConfig): Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }> {
  const started = Date.now();
  try {
    const r = await completeChat(cfg, [{ role: "user", content: "Reply with the single word OK." }], { maxTokens: 400, signal: AbortSignal.timeout(60_000) });
    const reply = r.text.trim();
    if (!reply && !r.reasoning) return { ok: false, latencyMs: Date.now() - started, error: "The model answered with nothing. Check the model name." };
    return { ok: true, latencyMs: Date.now() - started, reply: (reply || "(answered after thinking)").slice(0, 80) };
  } catch (e) {
    return { ok: false, latencyMs: Date.now() - started, error: e instanceof Error ? e.message : String(e) };
  }
}
