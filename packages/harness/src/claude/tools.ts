/**
 * Work AI's own tools for Super AI (docs/20-super-ai.md): the same browser, documents and calculator
 * tools, defined once in work-plugin/ and given to Claude Code as an in-process MCP server. Only the
 * shape changes: the Work AI engine's parameter lists become zod shapes and its results become MCP text.
 */
import { browserTools } from "../../work-plugin/browser.mjs";
import { calculatorTools } from "../../work-plugin/calculators.mjs";
import { documentTools } from "../../work-plugin/documents.mjs";
import { recallTools } from "../../work-plugin/recall.mjs";

/** A tool as work-plugin/ defines it (the Work AI engine's defineTool input). */
export interface PluginTool {
  name: string;
  description: string;
  parameters: Record<string, PluginParam>;
  output?: { render?: (args: unknown, value: unknown) => { type: string; text?: string }[] };
  execute: (args: Record<string, unknown>, exec: { signal?: AbortSignal }) => Promise<unknown>;
}
interface PluginParam {
  type: string;
  required?: boolean;
  description?: string;
  items?: { type: string };
}

type Z = typeof import("zod").z;
type Text = { content: { type: "text"; text: string }[]; isError?: boolean };

/** A Work AI engine parameter list as a zod shape (what the SDK's tool() takes). */
export function zodShape(z: Z, params: Record<string, PluginParam>): Record<string, unknown> {
  const one = (p: PluginParam): import("zod").ZodTypeAny => {
    switch (p.type) {
      case "integer":
        return z.number().int();
      case "number":
        return z.number();
      case "boolean":
        return z.boolean();
      case "array":
        return z.array(p.items ? one({ type: p.items.type }) : z.unknown());
      default:
        return z.string();
    }
  };
  return Object.fromEntries(
    Object.entries(params).map(([k, p]) => {
      let s = one(p);
      if (p.description) s = s.describe(p.description);
      return [k, p.required ? s : s.optional()];
    }),
  );
}

/** Run a Work AI engine tool for the SDK: its rendered text, or the error as a failed result the model reads. */
export async function runPluginTool(t: PluginTool, args: Record<string, unknown>, signal?: AbortSignal): Promise<Text> {
  try {
    const value = await t.execute(args ?? {}, { signal });
    const blocks = t.output?.render ? t.output.render(args, value) : [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
    const text = blocks.map((b) => (b.type === "text" ? (b.text ?? "") : "")).join("\n");
    return { content: [{ type: "text", text }] };
  } catch (e) {
    return { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true };
  }
}

/** Work AI's tool definitions for this task, by the same switches (browser, calculators; documents unless a review). */
export function workAiTools(
  spec: { browser?: boolean; calculators?: boolean; review?: boolean },
  call: (path: string, init?: RequestInit) => Promise<any>,
): PluginTool[] {
  const define = (d: unknown) => d as PluginTool;
  const browser = (body: object, signal?: AbortSignal) => call("/browser", { method: "POST", body: JSON.stringify(body), signal });
  const all = [
    ...(spec.browser ? (browserTools(define, browser) as PluginTool[]) : []),
    ...(spec.review ? [] : (documentTools(define, call) as PluginTool[])),
    ...(spec.calculators ? (calculatorTools(define, call) as PluginTool[]) : []),
    ...(recallTools(define, call) as PluginTool[]),
  ];
  // Claude Code reads an image with its own Read tool (there is no read_image here).
  return all.map((t) => ({ ...t, description: t.description.replace(/\bread_image\b/g, "Read") }));
}
