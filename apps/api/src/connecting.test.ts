/** Connectors on a network that drops connections (services/connecting.ts). */
import { describe, expect, it } from "vitest";
import { connecting, neverConnected } from "./services/connecting";

const failed = (code: string, extra: object = {}) => Object.assign(new TypeError("fetch failed"), { cause: { code, ...extra } });
/** A fetch that fails with these errors in turn, then answers. */
const flaky = (...errors: unknown[]) => {
  let calls = 0;
  const f = (async () => {
    const e = errors[calls++];
    if (e) throw e;
    return new Response("ok");
  }) as unknown as typeof fetch;
  return { f, calls: () => calls };
};

describe("trying again when no connection was made", () => {
  it("repeats a request that never left, at most three times in all", async () => {
    const twice = flaky(failed("UND_ERR_CONNECT_TIMEOUT"), failed("EAI_AGAIN"));
    expect(await (await connecting(twice.f)("https://x.test", { method: "POST" })).text()).toBe("ok");
    expect(twice.calls()).toBe(3);
    const down = flaky(...Array(5).fill(failed("UND_ERR_CONNECT_TIMEOUT")));
    await expect(connecting(down.f)("https://x.test")).rejects.toThrow("fetch failed");
    expect(down.calls()).toBe(3);
  });

  it("never repeats one that may have arrived, or one that was stopped", async () => {
    for (const e of [failed("UND_ERR_SOCKET"), failed("ECONNRESET"), failed("UND_ERR_HEADERS_TIMEOUT"), failed("ETIMEDOUT", { syscall: "read" }), new Error("other")]) {
      const once = flaky(e);
      await expect(connecting(once.f)("https://x.test", { method: "POST" })).rejects.toThrow();
      expect(once.calls()).toBe(1);
    }
    const stopped = flaky(failed("UND_ERR_CONNECT_TIMEOUT"));
    await expect(connecting(stopped.f)("https://x.test", { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(stopped.calls()).toBe(1);
    expect(neverConnected(failed("x", { errors: [{ code: "ETIMEDOUT", syscall: "connect" }, { code: "ENETUNREACH", syscall: "connect" }] }))).toBe(true);
    expect(neverConnected(failed("x", { errors: [{ code: "ETIMEDOUT", syscall: "connect" }, { code: "ECONNRESET" }] }))).toBe(false);
  });
});
