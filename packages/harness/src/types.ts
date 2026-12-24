/**
 * Engine-neutral contract between Aatmiq and an agent harness. Today the engine is the Work AI engine;
 * keeping this boundary means the product never depends on the Work AI engine's (developer-preview) internals.
 */

export type ApprovalMode = "risky" | "always" | "never";

export interface ConnectorSpec {
  /** Tool namespace: tools appear as mcp__<name>__<tool>. */
  name: string;
  /** What people call it ("Gmail"), and whose account it is, for the agent's brief. */
  displayName?: string;
  account?: string | null;
  url: string;
  headers?: Record<string, string>;
  /** Tool-name globs (without the mcp__name__ prefix) that need a person's approval. "*" = all. */
  approveTools: string[];
  /** Only the tools that suit the request are offered; the service has more. */
  partial?: boolean;
}

export interface TaskSpec {
  taskId: string;
  /** The task's private working folder (the agent can only change files here). */
  workdir: string;
  /** Engine state for this task (session log, config). */
  homeDir: string;
  /** Model route served by Aatmiq's gateway. */
  model: { key: string; name: string; contextWindow: number; vision?: boolean };
  /** Base URL of Aatmiq's internal API, reachable from the runtime. */
  controlUrl: string;
  /** Per-task secret for the gateway and control endpoints. */
  token: string;
  approvals: ApprovalMode;
  /** Ask before commands that use the network (when the sandbox can't block it). */
  askForNetwork: boolean;
  webSearch: boolean;
  /** web_image: a checked picture from the web, saved in the task's folder. */
  webImages?: boolean;
  /** The browser_* tools (a headless browser run by Aatmiq). */
  browser?: boolean;
  /** calculators_search and calculators_run (tested formulas). */
  calculators?: boolean;
  skillsDir: string | null;
  connectors: ConnectorSpec[];
  productName: string;
  /** Extra instructions placed in the system prompt (org/project). */
  instructions?: string;
  /**
   * Run the runtime as this Unix user/group (the API must run as root). Each task gets its own,
   * so tasks can't read each other's folders or the server's files.
   */
  uid?: number;
  gid?: number;
  /**
   * A reviewer's task (docs/19-work-ai-reliability-plan.md): it works on a copy and only tests, so a
   * command that would ask a person for approval (install, download, delete, move…) is refused
   * with a reason instead, and the review never waits for someone.
   */
  review?: boolean;
  /** "on": commands may only change the task folder (bwrap/Landlock). "off": rely on `uid` isolation alone. */
  sandbox?: "on" | "off";
  /** Container mode: this task's limits (the container launcher reads them; process mode ignores them). */
  container?: { cpus: number; memoryMb: number; pidsLimit: number; network: "proxy" | "none" };
  /**
   * Where the task may go (work-plugin/policy.mjs checkPlace): its own folders; Aatmiq's own data and the server's folder,
   * never; system and program folders without asking; anywhere else after a person approves. Every engine checks file
   * tools and the paths a command names, because where programs can't be confined (Windows, sandbox off) nothing else does.
   */
  confine?: Confine;
}

export type { Confine } from "../work-plugin/policy.mjs";
import type { Confine } from "../work-plugin/policy.mjs";

export type HarnessEvent =
  | { type: "user"; id: string; text: string }
  | { type: "assistant"; id: string; text: string; toolCalls: { callId: string; name: string }[]; usage?: { inputTokens: number; outputTokens: number } }
  | { type: "tool_call"; callId: string; name: string; args: unknown }
  /** `exitCode`: a shell command that exited non-zero. `notRun`: why a call was refused before it ran. */
  | { type: "tool_result"; callId: string; text: string; isError: boolean; exitCode?: number; notRun?: string }
  | { type: "plan"; items: { content: string; status: string }[] }
  | { type: "title"; title: string }
  /**
   * Older steps were condensed into a summary to make room in the model's context window: the
   * summary the agent goes on from, how many steps it replaced and about how many tokens those were.
   */
  | { type: "compacted"; summary: string; steps: number; tokens: number }
  | { type: "turn_end"; reason: string; error?: string }
  | { type: "status"; status: "running" | "idle" }
  | { type: "exit"; code: number | null; error?: string };

export interface TaskRuntime {
  readonly sessionId: string;
  /** Queue a message; resolves when the runtime accepted it. */
  send(text: string): Promise<void>;
  /** Stop the runtime (there is no mid-turn cancel in the protocol, so this ends the process). */
  stop(): Promise<void>;
  readonly alive: boolean;
}

export interface HarnessEngine {
  readonly id: string;
  start(spec: TaskSpec, onEvent: (e: HarnessEvent) => void): Promise<TaskRuntime>;
}
