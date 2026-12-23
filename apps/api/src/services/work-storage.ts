/**
 * Work AI storage (Admin → Work AI → Storage): task folders grow with every file an agent makes, so an admin can
 * - remove finished tasks (their timeline and their private folder) after N days without activity; pinned tasks, tasks
 *   still working and a person's own folders (Working in a folder) are never touched;
 * - cap how much one person's tasks may hold: over the cap, new tasks are refused with how much is used and what to do.
 * Usage is measured on disk (the task's private folder: files, notes, runtime) and kept for a few minutes.
 *
 * What a task downloaded and can download again (packages, build and browser caches), and its copies of the project's
 * files, are cleared once it has ended, so they don't fill the space: one website's packages can take over a gigabyte,
 * and a project's books are copied into every one of its tasks.
 */
import { and, eq, gt, inArray, isNull, lt, workTask, type DB } from "@aatmiq/db";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

const FINISHED = ["completed", "failed", "cancelled"] as const;
const CACHE_MS = 5 * 60_000;

/** Bytes under a folder (links not followed; unreadable parts skipped). */
export async function folderBytes(dir: string): Promise<number> {
  let total = 0;
  const walk = async (d: string) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const p = join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) total += (await stat(p).catch(() => null))?.size ?? 0;
    }
  };
  await walk(dir);
  return total;
}

/** Folders a package manager or a build makes again from the package.json beside them. */
const NODE_MADE = new Set(["node_modules", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache"]);
/** Caches that tools fill again by themselves. */
const TOOL_CACHES = new Set(["__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"]);
/** Caches in a task's private runtime folder: package managers' and the browser's (its sign-ins and settings stay). */
const RUNTIME_CACHES = new Set(["npm-cache", ".npm", "_cacache", "pnpm-cache", "optimization_guide_model_store", "component_crx_cache", "extensions_crx_cache", "GrShaderCache", "ShaderCache", "GraphiteDawnCache", "Code Cache", "Cache_Data", "GPUCache"]);
const VENVS = new Set([".venv", "venv"]);
const PYTHON_LISTS = ["requirements.txt", "pyproject.toml", "Pipfile"];

/**
 * Clears what a task's private folder can get back by itself, and returns the bytes freed. Only folders that can be
 * made again: node_modules and build caches with a package.json beside them, a Python environment with its list of
 * packages beside it, and tools' own caches. The person's files, the code and finished builds (dist, build) stay.
 * Links are neither followed nor removed, and anything that can't be removed (in use) is left.
 */
export async function clearRebuildable(taskDir: string): Promise<number> {
  let freed = 0;
  const clear = async (dir: string) => {
    const bytes = await folderBytes(dir);
    const gone = await rm(dir, { recursive: true, force: true, maxRetries: 2 }).then(() => true, () => false);
    freed += gone ? bytes : Math.max(0, bytes - (await folderBytes(dir)));
  };
  const walk = async (dir: string, rebuildable: (name: string, path: string, beside: Set<string>) => boolean | Promise<boolean>) => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    const files = new Set(entries.filter((e) => e.isFile()).map((e) => e.name));
    for (const e of entries) {
      if (!e.isDirectory() || e.name === ".git") continue;
      const p = join(dir, e.name);
      if (await rebuildable(e.name, p, files)) await clear(p);
      else await walk(p, rebuildable);
    }
  };
  await walk(join(taskDir, "files"), async (name, path, beside) => {
    if (TOOL_CACHES.has(name)) return true;
    if (NODE_MADE.has(name)) return beside.has("package.json");
    if (VENVS.has(name) && PYTHON_LISTS.some((f) => beside.has(f))) return access(join(path, "pyvenv.cfg")).then(() => true, () => false);
    return false;
  });
  // The engines install their own helper packages here again when a task starts.
  await walk(join(taskDir, "runtime"), (name, _path, beside) => RUNTIME_CACHES.has(name) || (name === "node_modules" && beside.has("package.json")));
  return freed;
}

/** Smaller copies aren't worth comparing. */
const MIN_COPY_BYTES = 256 * 1024;
export const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

/**
 * Clears a task's copies of its project's files, which are copied again whenever the task starts, and returns the bytes
 * freed. A copy goes only when it's byte for byte a file the project still has (`originals`: the hashes of its files of
 * that size): one the task changed, or whose original was removed from the project, stays.
 */
export async function clearProjectCopies(dir: string, originals: (size: number) => Promise<Set<string>>): Promise<number> {
  let freed = 0;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile()) continue;
    const p = join(dir, e.name);
    try {
      const { size } = await stat(p);
      if (size < MIN_COPY_BYTES) continue;
      const known = await originals(size);
      if (!known.size) continue;
      const hash = createHash("sha256");
      await pipeline(createReadStream(p), hash);
      if (!known.has(hash.digest("hex"))) continue;
      await rm(p, { force: true });
      freed += size;
    } catch {
      /* unreadable or in use: it stays */
    }
  }
  return freed;
}

/** Ended, unpinned tasks: those that ended between `from` and `to` (from null: any time before `to`). */
export async function endedTasks(db: DB, from: Date | null, to: Date): Promise<{ id: string; userId: string; finishedAt: Date | null; projectId: string | null; parentId: string | null }[]> {
  return db
    .select({ id: workTask.id, userId: workTask.userId, finishedAt: workTask.finishedAt, projectId: workTask.projectId, parentId: workTask.parentId })
    .from(workTask)
    .where(and(inArray(workTask.status, [...FINISHED]), eq(workTask.pinned, false), lt(workTask.finishedAt, to), ...(from ? [gt(workTask.finishedAt, from)] : [])));
}

const usageCache = new Map<string, { bytes: number; at: number }>();

/** What one person's tasks hold on disk. */
export async function userTaskBytes(db: DB, taskDir: (id: string) => string, userId: string, opts: { fresh?: boolean } = {}): Promise<number> {
  const hit = usageCache.get(userId);
  if (hit && !opts.fresh && Date.now() - hit.at < CACHE_MS) return hit.bytes;
  const tasks = await db.select({ id: workTask.id }).from(workTask).where(eq(workTask.userId, userId));
  let bytes = 0;
  for (const t of tasks) bytes += await folderBytes(taskDir(t.id));
  usageCache.set(userId, { bytes, at: Date.now() });
  return bytes;
}

export const forgetUsage = (userId?: string) => (userId ? usageCache.delete(userId) : usageCache.clear());

/** Finished, unpinned tasks with no activity for `days` (top-level ones; their reviewers go with them). */
export async function oldTasks(db: DB, days: number, limit = 200): Promise<{ id: string; userId: string }[]> {
  return db
    .select({ id: workTask.id, userId: workTask.userId })
    .from(workTask)
    .where(and(inArray(workTask.status, [...FINISHED]), eq(workTask.pinned, false), isNull(workTask.parentId), lt(workTask.updatedAt, new Date(Date.now() - days * 86_400_000))))
    .limit(limit);
}

export const mb = (bytes: number) => Math.round((bytes / 1024 / 1024) * 10) / 10;
