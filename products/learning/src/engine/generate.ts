/**
 * One model call whose reply must be JSON of a given shape. The reply is checked against the schema before anything is
 * stored; when it doesn't fit, the model is shown what was wrong and asked once more. A model stuck repeating itself
 * is stopped and asked afresh, a little more freely; a server that is briefly down gets one more try after a pause.
 */
import type { z } from "zod";
import { completeChat, GatewayError, type ChatMessage, type ModelConfig, type Usage } from "./gateway";
import { parseModelJson } from "./schemas";

/** The reply didn't pass the schema twice: nothing is stored. */
export class OutputError extends Error {}

/** The model took longer than the call allows. */
export class TimeoutError extends Error {}

/** How long to wait before asking a server that failed once more. */
const SERVER_RETRY_MS = Number(process.env.LEARNING_RETRY_MS ?? 20_000);

export interface GenerateOpts<T extends z.ZodType> {
  model: ModelConfig;
  messages: ChatMessage[];
  schema: T;
  maxTokens: number;
  /** 2 (the default) gives the model one chance to fix a reply in the wrong shape; 1 when the caller has a fallback. */
  attempts?: 1 | 2;
  /** How long each attempt may take. */
  timeoutMs?: number;
  /** Told about every call made: for the usage record. */
  onUsage?: (u: Usage, seconds: number, ok: boolean) => void;
}

export async function generateJson<T extends z.ZodType>(o: GenerateOpts<T>): Promise<{ value: z.infer<T>; tokens: { input: number; output: number } }> {
  const messages = [...o.messages];
  const tokens = { input: 0, output: 0 };
  let lastError = "";
  let looped = false;
  for (let attempt = 0; attempt < (o.attempts ?? 2); attempt++) {
    const started = Date.now();
    const signal = o.timeoutMs ? AbortSignal.timeout(o.timeoutMs) : undefined;
    const sampling = looped ? { temperature: 0.7, extraBody: { frequency_penalty: 0.3 } } : { temperature: 0.3 };
    const ask = () => completeChat(o.model, messages, { maxTokens: o.maxTokens, ...sampling, signal, stopOnLoop: true });
    let r: Awaited<ReturnType<typeof completeChat>>;
    try {
      try {
        r = await ask();
      } catch (e) {
        // A server that is restarting or briefly unreachable gets one more try; a refused key or our own time limit doesn't.
        const transient = !signal?.aborted && e instanceof GatewayError && (e.status >= 500 || e.status === 503);
        if (!transient) throw e;
        await new Promise((res) => setTimeout(res, SERVER_RETRY_MS));
        r = await ask();
      }
    } catch (e) {
      throw signal?.aborted ? new TimeoutError("The model didn't answer in time.") : e;
    }
    if (signal?.aborted) throw new TimeoutError("The model didn't answer in time.");
    tokens.input += r.usage.inputTokens;
    tokens.output += r.usage.outputTokens;
    looped = !!r.looped;
    const parsed = r.looped ? ({ ok: false, error: "The model got stuck repeating itself." } as const) : parseModelJson(o.schema, r.text);
    o.onUsage?.(r.usage, (Date.now() - started) / 1000, parsed.ok);
    if (parsed.ok) return { value: parsed.value as z.infer<T>, tokens };
    lastError = parsed.error;
    if (r.looped) continue;
    messages.push({ role: "assistant", content: r.text.slice(0, 20_000) }, { role: "user", content: `That reply didn't match the required JSON shape: ${parsed.error}. Reply again with only the corrected JSON object.` });
  }
  throw new OutputError(`The model's reply didn't match the required format: ${lastError}`.slice(0, 500));
}

/** What a person is told when a call failed: what happened and what to do. */
export function errorText(e: unknown): string {
  if (e instanceof OutputError) return "The model's reply didn't match the required format twice, so nothing was saved. Try again, or use a stronger model in Settings.";
  if (e instanceof TimeoutError) return "The model didn't answer in time. Try again.";
  if (e instanceof GatewayError) return e.message;
  return "The model failed to respond. Try again.";
}
