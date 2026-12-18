/**
 * The question tool: the agent asks the person something it can't decide itself, on the same question card as
 * Agent AI's (an approval with toolName "question" and the questions in its detail). The person picks options or
 * writes their own answer; that comes back as the tool's result. A question no one answers (expired, skipped, a
 * reviewer's) comes back as "choose yourself", so the agent goes on instead of stopping.
 * Plain JavaScript on purpose: loaded directly by the harness runtime.
 */

export const NO_ANSWER = "No answer from the person: choose what fits best, and say in your reply what you chose.";
const POLL_SECONDS = 25;
const clip = (s, n) => String(s ?? "").trim().slice(0, n);

/** The question as the card shows it (the same shape Agent AI's questions have). */
export function questionOf(a) {
  const options = (Array.isArray(a?.options) ? a.options : a?.options ? [a.options] : [])
    .map((o) => clip(typeof o === "object" && o ? o.label : o, 200))
    .filter(Boolean)
    .slice(0, 20)
    .map((label) => ({ label }));
  return { question: clip(a?.question, 1000), ...(clip(a?.header, 60) ? { header: clip(a.header, 60) } : {}), multiple: a?.multiple === true, options };
}

/**
 * @param {Function} defineTool the Work AI engine's defineTool
 * @param {(path: string, init?: object) => Promise<any>} call Aatmiq's internal API
 * @param {{ review?: boolean }} opts a reviewer never waits for a person
 */
export function questionTools(defineTool, call, opts = {}) {
  return [
    defineTool({
      name: "question",
      description:
        "Ask the person a question and wait for their answer, when a choice is theirs to make (which option, units, a name, a preference) and the request doesn't settle it, or when they asked you to ask. Give the choices as options; they can also write their own answer. One question per call. Don't ask what you can find out yourself.",
      parameters: {
        question: { type: "string", required: true, description: "The question, complete and on its own, like \"Metric or imperial units?\"." },
        options: { type: "array", items: { type: "string" }, description: "The choices to offer, like [\"Metric\", \"Imperial\"]." },
        multiple: { type: "boolean", description: "The person may pick more than one option." },
        header: { type: "string", description: "A short label for the card (a few words)." },
      },
      output: {
        schema: { type: "object", additionalProperties: false, properties: { text: { type: "string", required: true } } },
        render: (_args, value) => [{ type: "text", text: value.text }],
      },
      timeoutMs: 24 * 60 * 60_000,
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const q = questionOf(args);
        if (!q.question) return { text: "The question was empty: nothing was asked." };
        if (opts.review) return { text: NO_ANSWER };
        try {
          const { id } = await call("/approvals", { method: "POST", body: JSON.stringify({ callId: exec?.callId ?? null, toolName: "question", reason: "The agent has a question", detail: { questions: [q] } }), signal: exec?.signal });
          for (;;) {
            if (exec?.signal?.aborted) return { text: "The task was stopped before the person answered." };
            const r = await call(`/approvals/${encodeURIComponent(id)}?wait=${POLL_SECONDS}`, { signal: exec?.signal });
            if (r.status === "pending") continue;
            const got = r.status === "approved" && Array.isArray(r.answers) ? r.answers[0] : null;
            const answer = Array.isArray(got) ? got.map(String).filter((s) => s.trim()) : [];
            return { text: answer.length ? `The person answered: ${answer.join(", ")}` : NO_ANSWER };
          }
        } catch {
          return { text: NO_ANSWER };
        }
      },
    }),
  ];
}
