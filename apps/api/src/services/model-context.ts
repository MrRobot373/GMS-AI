/**
 * Ollama uses num_ctx as the context window for a call; without it the server's default (often 16K) applies and longer
 * prompts are cut silently. Sent to Ollama providers, and to OpenAI-compatible servers with Ollama behind them (LiteLLM)
 * whose host is in OLLAMA_CONTEXT_HOSTS; others may refuse a field they don't know.
 */
export function contextRequest(provider: { type?: string | null; baseUrl?: string | null }, contextLength: number | null, ollamaHosts: string[] = []): { num_ctx?: number } {
  if (!contextLength || contextLength <= 0) return {};
  if (provider.type !== "ollama") {
    const url = provider.baseUrl && URL.canParse(provider.baseUrl) ? new URL(provider.baseUrl) : null;
    if (!url || !ollamaHosts.some((h) => h === url.hostname || h === url.host)) return {};
  }
  return { num_ctx: contextLength };
}

/** The window a chat request must fit in: the model's, or a safe default when the admin didn't set one. */
export const DEFAULT_CHAT_WINDOW = 16_384;
/** Tokens kept free for the reply. */
export const answerRoom = (window: number) => Math.min(8192, Math.max(2048, Math.floor(window * 0.2)));
