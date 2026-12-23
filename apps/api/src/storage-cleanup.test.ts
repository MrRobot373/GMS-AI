/**
 * Storage that doesn't fill up by itself (docs/24-storage.md): an ended task's downloaded packages and caches are cleared
 * and nothing else is; people and admins are told before a space is full.
 */
import type { HarnessEngine } from "@aatmiq/harness";
import { document, eq, sql, workTask } from "@aatmiq/db";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../test/gem-harness";
import type { AppContext } from "./context";
import { measureNow } from "./services/storage-usage";
import { clearRebuildable } from "./services/work-storage";

const put = async (root: string, path: string, bytes = 1000) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), Buffer.alloc(bytes));
};

describe("what is cleared from an ended task", () => {
  it("clears what can be made again and keeps everything else", async () => {
    const dir = await mkdtemp(join(tmpdir(), "clear-"));
    const outside = await mkdtemp(join(tmpdir(), "clear-own-"));
    await put(outside, "mine.txt");
    const gone = ["files/node_modules/a/index.js", "files/.next/cache/x", "files/client/node_modules/b/index.js", "files/py/.venv/pyvenv.cfg", "files/py/__pycache__/a.pyc", "runtime/agent/localappdata/npm-cache/x", "runtime/browser/data/optimization_guide_model_store/m", "runtime/agent/config/x/node_modules/p/index.js"];
    const kept = [
      "files/package.json",
      "files/src/index.js",
      "files/dist/index.html",
      "files/build/app.js",
      "files/client/package.json",
      "files/py/requirements.txt",
      // Nothing beside them says how to get these back.
      "files/loose/node_modules/c/index.js",
      "files/loose/.venv/pyvenv.cfg",
      "files/.git/node_modules/x",
      // The browser's sign-ins, and the task's own state.
      "runtime/browser/data/Default/Cookies",
      "runtime/state.json",
      "runtime/agent/config/x/package.json",
    ];
    for (const p of [...gone, ...kept]) await put(dir, p);
    // A workspace links its own packages into node_modules: the link goes, what it points at stays.
    await symlink(join(dir, "files/client"), join(dir, "files/node_modules/client"), "junction");
    await symlink(outside, join(dir, "files/linked"), "junction");
    expect(await clearRebuildable(dir)).toBe(gone.length * 1000);
    for (const p of gone) expect(existsSync(join(dir, p)), p).toBe(false);
    for (const p of kept) expect(existsSync(join(dir, p)), p).toBe(true);
    expect(existsSync(join(outside, "mine.txt"))).toBe(true);
    expect(await clearRebuildable(dir)).toBe(0);
    expect(await clearRebuildable(join(dir, "no-such-task"))).toBe(0);
  });
});

const d = process.env.TEST_DATABASE_URL ? describe : describe.skip;
const MB = 1024 * 1024;

d("ended tasks and storage warnings", () => {
  let h: Harness;
  let workDir = "";
  let ctx: AppContext;
  let clearEnded: (o?: { all?: boolean }) => Promise<{ tasks: number; bytes: number }>;
  const engine: HarnessEngine = { id: "stub", start: async () => ({ sessionId: "s", alive: true, send: async () => undefined, stop: async () => undefined }) };

  beforeAll(async () => {
    workDir = await mkdtemp(join(tmpdir(), "sc-work-"));
    h = await startHarness({ workDir }, { workEngine: engine });
    await h.app.listen({ port: 0, host: "127.0.0.1" });
    const p = await h.call(h.owner, "POST", "/api/admin/providers", { name: "Mock", type: "mock" });
    const m = await h.call(h.owner, "POST", "/api/admin/models", { providerId: p.json.id, modelKey: "aatmiq-demo", displayName: "Demo", sections: ["chat", "work"] });
    await h.call(h.owner, "PUT", `/api/admin/workspaces/${h.workspaceId}/models`, { modelIds: [m.json.id], defaultModelId: m.json.id });
    const runner = h.app.workRunner;
    ctx = (runner as unknown as { ctx: AppContext }).ctx;
    clearEnded = (o) => runner.clearEndedTasks(o);
  }, 60_000);
  afterAll(async () => {
    await h?.call(h.owner, "PUT", "/api/admin/storage", { personMb: 2048, projectMb: 5120, orgMb: null });
    await h?.close();
  });

  /** A task with 1 MB of packages and 1 MB of its own, that ended `minutesAgo` (null: still working). */
  const task = async (minutesAgo: number | null, extra: Partial<typeof workTask.$inferInsert> = {}) => {
    const t = (await h.call(h.alice, "POST", "/api/work/tasks", { workspaceId: h.workspaceId, prompt: "Build a site", start: false })).json;
    await put(join(workDir, t.id), "files/package.json", 10);
    await put(join(workDir, t.id), "files/app.js", MB);
    await put(join(workDir, t.id), "files/node_modules/x.js", MB);
    await h.db
      .update(workTask)
      .set({ ...(minutesAgo === null ? { status: "running" as const } : { status: "completed" as const, finishedAt: sql`now() - make_interval(mins => ${minutesAgo})` as never }), ...extra })
      .where(eq(workTask.id, t.id));
    return t.id as string;
  };
  const has = (id: string) => existsSync(join(workDir, id, "files/node_modules"));
  const notes = async (j: Harness["alice"]) => ((await h.call(j, "GET", "/api/notifications")).json as { type: string; title: string }[]).filter((n) => n.type === "storage");

  it("clears tasks that ended and are no longer kept ready; the button does older ones", async () => {
    const [ended, justNow, working, pinned, old] = [await task(60), await task(1), await task(null), await task(60, { pinned: true }), await task(10 * 1440)];
    await h.call(h.owner, "PUT", "/api/admin/work", { clearPackages: false });
    expect(await clearEnded()).toEqual({ tasks: 0, bytes: 0 });
    await h.call(h.owner, "PUT", "/api/admin/work", { clearPackages: true });
    expect(await clearEnded()).toEqual({ tasks: 1, bytes: MB });
    expect([ended, justNow, working, pinned, old].map(has)).toEqual([false, true, true, true, true]);
    expect(existsSync(join(workDir, ended, "files/app.js"))).toBe(true);

    expect((await h.call(h.alice, "POST", "/api/admin/work/clear-packages")).status).toBe(403);
    expect((await h.call(h.owner, "POST", "/api/admin/work/clear-packages")).status).toBe(200);
    await expect.poll(async () => (await notes(h.owner))[0]?.title, { timeout: 5000 }).toBe("Cleared 1 MB of packages and copies from 1 tasks");
    expect([justNow, working, pinned, old].map(has)).toEqual([true, true, true, false]);

    // Freed space counts at once.
    await measureNow(ctx);
    const before = (await h.call(h.alice, "GET", "/api/storage")).json.usedBytes;
    await h.db.update(workTask).set({ finishedAt: sql`now() - interval '1 hour'` as never }).where(eq(workTask.id, justNow));
    await clearEnded();
    expect((await h.call(h.alice, "GET", "/api/storage")).json.usedBytes).toBe(before - MB);
    // A follow-up that ends later is cleared again.
    await put(join(workDir, ended), "files/node_modules/y.js", MB);
    await h.db.update(workTask).set({ finishedAt: sql`now() - interval '30 minutes'` as never }).where(eq(workTask.id, ended));
    expect((await clearEnded()).tasks).toBe(1);
  }, 60_000);

  it("clears copies the project still has, and keeps changed ones and ones whose original is gone", async () => {
    const projectId = (await h.call(h.alice, "POST", "/api/projects", { workspaceId: h.workspaceId, name: "Copies" })).json.id;
    const book = Buffer.alloc(MB, "book");
    const other = Buffer.alloc(MB, "gone");
    for (const [name, data] of [["book.txt", book], ["gone.txt", other]] as const) {
      const r = await h.upload(h.alice, `/api/projects/${projectId}/sources/upload`, {}, { name, type: "text/plain", data });
      expect(r.status).toBe(200);
    }
    await h.settle();
    await h.db.delete(document).where(eq(document.name, "gone.txt"));
    const id = await task(60, { projectId });
    const dir = join(workDir, id, "files/project");
    await mkdir(dir, { recursive: true });
    const changed = Buffer.from(book);
    changed[10] = 0;
    for (const [name, data] of [["book.txt", book], ["changed.txt", changed], ["gone.txt", other], ["README.md", Buffer.from("list")]] as const) await writeFile(join(dir, name), data);
    // The same bytes outside the project folder are the task's own.
    await writeFile(join(workDir, id, "files/result.txt"), book);
    expect(await clearEnded()).toEqual({ tasks: 1, bytes: 2 * MB });
    expect(["book.txt", "changed.txt", "gone.txt", "README.md", "../result.txt"].map((f) => existsSync(join(dir, f)))).toEqual([false, true, true, true, true]);
    await h.call(h.alice, "DELETE", `/api/projects/${projectId}`);
  }, 60_000);

  it("tells the person at 80% and when full, and admins from 90%, once each", async () => {
    await h.db.delete(workTask);
    await measureNow(ctx);
    await h.call(h.owner, "PUT", "/api/admin/storage", { personMb: 100 });
    const keep = (mb: number) => h.db.insert(document).values({ workspaceId: h.workspaceId, ownerId: h.ids.alice, name: `f${mb}.pdf`, mimeType: "application/pdf", sizeBytes: mb * MB, storageKey: `t/${Math.random()}`, status: "ready" });
    const tick = async () => (await h.app.health.tick({ force: true }))!;
    const storage = (r: Awaited<ReturnType<typeof tick>>) => r.report.checks.filter((c) => c.area === "Storage").map((c) => `${c.level}: ${c.summary}`);

    expect(storage(await tick())).toEqual(["ok: Every person and project has room left."]);
    await keep(82);
    expect(storage(await tick())).toEqual(["ok: Every person and project has room left."]);
    expect((await notes(h.alice)).map((n) => n.title)).toEqual(["Your space is nearly full: 82 MB of 100 MB used"]);

    await keep(10);
    const r = await tick();
    expect(storage(r)).toEqual(["warn: Alice Engineer is nearly out of space (92 MB of 100 MB)."]);
    expect(r.told).toContainEqual({ id: `storage:user:${h.ids.alice}`, kind: "problem" });
    expect((await tick()).told.filter((t) => t.id.startsWith("storage"))).toEqual([]);
    expect(await notes(h.alice)).toHaveLength(1);

    await keep(10);
    expect((await tick()).told).toContainEqual({ id: `storage:user:${h.ids.alice}`, kind: "problem" });
    expect((await notes(h.alice)).map((n) => n.title)).toContain("Your space is full: 102 MB of 100 MB used");
    // Others hear nothing, and with room again it starts over.
    expect(await notes(h.bob)).toHaveLength(0);
    await h.db.delete(document);
    expect(storage(await tick())).toEqual(["ok: Every person and project has room left."]);
    await keep(85);
    await tick();
    expect(await notes(h.alice)).toHaveLength(3);
  }, 60_000);
});
