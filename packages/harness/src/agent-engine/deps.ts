/**
 * The Agent AI engine installs its plugin package (@opencode-ai/plugin and ~60 MB of dependencies) from npm into every config
 * folder it reads, and the first step of a task waits for that: about three minutes per task, since each task has a
 * fresh folder. Instead one install per Agent AI engine version is kept in the system's temp folder, and each task's config
 * folder links to it: the Agent AI engine finds the package there and skips the install.
 *
 * The shared install is made once, in the background, by the first task that finds none (that task still installs for
 * itself, as before). It is read-only for tasks: a complete install is never installed over.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const MARK = join("node_modules", ".package-lock.json");

/** What the Agent AI engine writes in a config folder's package.json (the plugin at the Agent AI engine's own version). */
export const depsManifest = (version: string) => `${JSON.stringify({ dependencies: { "@opencode-ai/plugin": version } }, null, 2)}\n`;

/** Where the shared install for this Agent AI engine version lives. */
export const sharedDepsDir = (version: string, root = tmpdir()) => join(root, "aatmiq-agent-engine", `deps-${version.replace(/[^\w.-]/g, "_")}`);

/** Whether a folder holds a finished install. */
export const depsReady = (dir: string) => existsSync(join(dir, MARK)) && existsSync(join(dir, "package.json"));

/** npm as installed with this Node (run by Node itself: the npm launcher may not be on the server's PATH). */
function npmCli(): string | null {
  const bin = dirname(process.execPath);
  for (const p of [join(bin, "node_modules", "npm", "bin", "npm-cli.js"), join(bin, "..", "lib", "node_modules", "npm", "bin", "npm-cli.js")]) if (existsSync(p)) return p;
  return null;
}

let building: Promise<void> | null = null;

/** Install the plugin package into the shared folder, once per process (in a side folder, moved into place when done). */
export function buildSharedDeps(version: string, root = tmpdir()): Promise<void> {
  const dir = sharedDepsDir(version, root);
  if (depsReady(dir)) return Promise.resolve();
  building ??= (async () => {
    const work = `${dir}.part-${process.pid}`;
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true });
    await writeFile(join(work, "package.json"), depsManifest(version));
    const args = ["install", "--no-audit", "--no-fund", "--loglevel=error"];
    const cli = npmCli();
    const ok = await new Promise<boolean>((resolve) => {
      try {
        const npm = cli
          ? spawn(process.execPath, [cli, ...args], { cwd: work, stdio: "ignore", windowsHide: true })
          : spawn("npm", args, { cwd: work, stdio: "ignore", windowsHide: true, shell: process.platform === "win32" });
        npm.on("error", () => resolve(false));
        npm.on("exit", (code) => resolve(code === 0));
      } catch {
        resolve(false);
      }
    });
    if (!ok || !depsReady(work)) {
      await rm(work, { recursive: true, force: true });
      return;
    }
    if (depsReady(dir)) await rm(work, { recursive: true, force: true });
    else {
      await rm(dir, { recursive: true, force: true });
      await rename(work, dir);
    }
  })()
    .catch(() => undefined)
    .finally(() => {
      building = null;
    });
  return building;
}

/**
 * Give a task's Agent AI engine config folder the shared install: its package.json and lock file, and node_modules linked
 * (a junction on Windows, which needs no admin rights). Returns false when there is none yet; then the build starts in
 * the background and the Agent AI engine installs for this task itself.
 */
export async function linkSharedDeps(configDir: string, version: string, root = tmpdir()): Promise<boolean> {
  const dir = sharedDepsDir(version, root);
  if (!depsReady(dir)) {
    void buildSharedDeps(version, root);
    return false;
  }
  try {
    await mkdir(configDir, { recursive: true });
    await cp(join(dir, "package.json"), join(configDir, "package.json"));
    if (existsSync(join(dir, "package-lock.json"))) await cp(join(dir, "package-lock.json"), join(configDir, "package-lock.json"));
    await rm(join(configDir, "node_modules"), { recursive: true, force: true });
    await symlink(join(dir, "node_modules"), join(configDir, "node_modules"), process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    return false;
  }
}
