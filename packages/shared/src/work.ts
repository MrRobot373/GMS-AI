import { z } from "zod";

export const DEFAULT_WORK_SETTINGS = {
  approvals: "risky" as "risky" | "always" | "never",
  searxngUrl: null as string | null,
  allowNetwork: false,
  maxConcurrentPerUser: 2,
  /** Tasks working at once across the organization (the model server's capacity); more wait in line. */
  maxRunning: 8,
  idleMinutes: 15,
  /** Built-in library skills turned off for the organization (by name). */
  disabledLibrarySkills: [] as string[],
  /** The agent may use a browser (open pages, click, fill in forms). */
  browser: true,
  /** Super AI: the Claude Code engine, offered beside Work AI (docs/20-super-ai.md). Off until an admin turns it on. */
  superAi: false,
  /** Agent AI: tasks on the Agent AI engine (docs/22-agent-ai.md). */
  agentAi: true,
  /** Computer AI: tasks that use the screen, mouse and keyboard of the machine Aatmiq runs on (docs/23-computer-ai.md). Admins only. */
  computerAi: false,
  /** Internal hosts the browser may open anyway (private addresses are refused otherwise). */
  browserAllowedHosts: [] as string[],
  /**
   * Folders (absolute paths on the machine Aatmiq runs on) people may point a task at, so it works there directly instead
   * of in a private copy (docs/06-work-ai.md, "Working in a folder"). A task's folder must be inside one of them. Empty:
   * the feature is off unless WORK_FOLDERS names some.
   */
  folderRoots: [] as string[],
  /** Remove finished, unpinned tasks after this many days without activity (null: keep them). */
  taskRetentionDays: null as number | null,
  /** How much one person's tasks may hold on disk, in MB (null: no limit). */
  taskStorageMbPerUser: null as number | null,
  /** Clear an ended task's downloaded packages and caches (they can be downloaded again); its files stay. */
  clearPackages: true,
  /** Container mode: CPUs, memory and internet access per task. */
  containerCpus: 2,
  containerMemoryMb: 4096,
  /** "proxy": public internet through Aatmiq's filtering proxy. "none": no internet. */
  containerNetwork: "proxy" as "proxy" | "none",
};
export type WorkSettingsValue = typeof DEFAULT_WORK_SETTINGS;

export const workSettingsSchema = z.object({
  approvals: z.enum(["risky", "always", "never"]).optional(),
  searxngUrl: z.url().nullable().optional().or(z.literal("").transform(() => null)),
  allowNetwork: z.boolean().optional(),
  maxConcurrentPerUser: z.number().int().min(1).max(20).optional(),
  maxRunning: z.number().int().min(1).max(500).optional(),
  idleMinutes: z.number().int().min(1).max(240).optional(),
  disabledLibrarySkills: z.array(z.string().max(80)).max(500).optional(),
  browser: z.boolean().optional(),
  superAi: z.boolean().optional(),
  agentAi: z.boolean().optional(),
  computerAi: z.boolean().optional(),
  folderRoots: z.array(z.string().trim().min(1).max(500)).max(100).optional(),
  taskRetentionDays: z.number().int().min(1).max(3650).nullable().optional(),
  taskStorageMbPerUser: z.number().int().min(10).max(10_000_000).nullable().optional(),
  clearPackages: z.boolean().optional(),
  containerCpus: z.number().min(0.25).max(64).optional(),
  containerMemoryMb: z.number().int().min(256).max(262_144).optional(),
  containerNetwork: z.enum(["proxy", "none"]).optional(),
  browserAllowedHosts: z
    .array(z.string().trim().toLowerCase().regex(/^(\*\.)?[a-z0-9.-]+$|^[0-9a-f:.]+$/, "Use host names like intranet.acme.com or *.acme.internal"))
    .max(200)
    .optional(),
});

export const workTaskCreateSchema = z.object({
  workspaceId: z.string(),
  prompt: z.string().trim().min(1).max(50_000),
  modelId: z.string().optional(),
  projectId: z.string().optional(),
  /** Which agent engine runs it: Work AI's ("work"), Super AI's Claude Code ("claude") or Agent AI's engine ("agent"). */
  engine: z.enum(["work", "claude", "agent", "computer"]).default("work"),
  /** A folder on the server to work in directly (inside one an admin allowed), instead of a private copy. */
  folder: z.string().trim().min(1).max(1000).optional(),
  /** In a project with a shared folder: use a private copy instead of the project's folder. */
  privateCopy: z.boolean().optional(),
  /** false: create the task without starting it (to add files first), then send the prompt as a message. */
  start: z.boolean().default(true),
});

export const workMessageSchema = z.object({ prompt: z.string().trim().min(1).max(50_000) });

export const skillSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(500),
  body: z.string().trim().min(1).max(50_000),
  scope: z.enum(["org", "personal"]).default("personal"),
  enabled: z.boolean().default(true),
});

/** Five fields: minute hour day-of-month month day-of-week. */
export const cronSchema = z
  .string()
  .trim()
  .refine((s) => s.split(/\s+/).length === 5, "Use five fields: minute hour day month weekday");

export const scheduleSchema = z.object({
  workspaceId: z.string(),
  name: z.string().trim().min(1).max(80),
  prompt: z.string().trim().min(1).max(20_000),
  cron: cronSchema,
  timezone: z.string().trim().min(1).max(64).default("UTC"),
  modelId: z.string().nullable().optional(),
  /** Runs become tasks in this project. */
  projectId: z.string().nullable().optional(),
  enabled: z.boolean().default(true),
});

export const connectorSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[a-z0-9_-]{1,32}$/, "Use 1–32 lowercase letters, digits, - or _"),
  displayName: z.string().trim().min(1).max(60),
  url: z.url(),
  /** Catalog entry this came from (fills in defaults). */
  catalogId: z.string().trim().max(60).nullable().optional(),
  /** Defaults to "token" when headers are given, else "none". */
  auth: z.enum(["none", "token", "oauth"]).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  /** OAuth app from the service (needed where it doesn't support automatic registration). */
  oauthClientId: z.string().trim().max(500).nullable().optional(),
  oauthClientSecret: z.string().trim().max(2000).nullable().optional(),
  oauthScopes: z.string().trim().max(2000).nullable().optional(),
  approveTools: z.string().trim().max(1000).default("*"),
  enabled: z.boolean().default(true),
});

export const connectorUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(60).optional(),
  url: z.url().optional(),
  auth: z.enum(["none", "token", "oauth"]).optional(),
  /** Replaces all headers; omit to keep them. */
  headers: z.record(z.string(), z.string()).optional(),
  /** Replaces the OAuth app; omit to keep it, null to clear it. */
  oauthClientId: z.string().trim().max(500).nullable().optional(),
  oauthClientSecret: z.string().trim().max(2000).nullable().optional(),
  oauthScopes: z.string().trim().max(2000).nullable().optional(),
  approveTools: z.string().trim().max(1000).optional(),
  enabled: z.boolean().optional(),
});
