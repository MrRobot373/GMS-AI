/**
 * Every API route goes through `route`: it refuses what a web page on another site could otherwise make your browser
 * do here (a change sent from another origin; a request to a host name that isn't this computer's, as DNS rebinding
 * would make), validates the body, and turns errors into a message a person can act on.
 */
import type { z } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);
/** More host names this app may be reached by (LEARNING_ALLOWED_HOSTS=learning.lan,10.0.0.5), for a server setup. */
const extraHosts = () => (process.env.LEARNING_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
const hostname = (host: string) => host.toLowerCase().replace(/:\d+$/, "");

function guard(req: Request) {
  const host = req.headers.get("host") ?? "";
  if (host && !LOCAL_HOSTS.has(hostname(host)) && !extraHosts().includes(hostname(host))) throw new HttpError(403, "This address isn't allowed. Open Learning AI at http://localhost.");
  if (req.method !== "GET" && req.method !== "HEAD") {
    const origin = req.headers.get("origin");
    if (origin && new URL(origin).host !== host) throw new HttpError(403, "Requests from other sites aren't allowed.");
  }
}

type Ctx<P> = { params: Promise<P> };

export function route<P = Record<string, never>>(handler: (req: Request, params: P) => Promise<unknown> | unknown) {
  return async (req: Request, ctx: Ctx<P>) => {
    try {
      guard(req);
      const out = await handler(req, await ctx.params);
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) return Response.json({ error: e.message }, { status: e.status });
      console.error("[learning-ai]", e);
      return Response.json({ error: "Something went wrong on the server. Try again." }, { status: 500 });
    }
  };
}

export async function body<T extends z.ZodType>(req: Request, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new HttpError(400, "Send the request as JSON.");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError(400, r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "));
  return r.data;
}

export const ordinalOf = (n: string) => {
  const v = Number(n);
  if (!Number.isInteger(v) || v < 0 || v > 200) throw new HttpError(404, "Lesson not found.");
  return v;
};
