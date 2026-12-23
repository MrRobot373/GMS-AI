/**
 * A fetch that tries again when no connection was made. On a network that drops connection requests, a call fails
 * although the service is fine; since nothing was sent, trying again is safe for every request, changes included. A
 * request that did go out is never repeated here.
 */
const NOT_CONNECTED = new Set(["UND_ERR_CONNECT_TIMEOUT", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT"]);

/** Whether a failed fetch never reached the other side. */
export function neverConnected(e: unknown): boolean {
  const cause = (e as { cause?: { code?: string; syscall?: string; errors?: { code?: string; syscall?: string }[] } } | null)?.cause;
  if (!cause) return false;
  // Several addresses tried at once: every one of them must have failed to connect.
  const all = cause.errors?.length ? cause.errors : [cause];
  // ETIMEDOUT also ends connections that were open: only the one from connecting counts.
  return all.every((c) => !!c.code && NOT_CONNECTED.has(c.code) && (c.code !== "ETIMEDOUT" || c.syscall === "connect"));
}

export function connecting(fetchImpl: typeof fetch, tries = 3): typeof fetch {
  return async (input, init) => {
    for (let n = 1; ; n++) {
      try {
        return await fetchImpl(input, init);
      } catch (e) {
        if (n >= tries || init?.signal?.aborted || !neverConnected(e)) throw e;
      }
    }
  };
}
