/**
 * Storage limits (docs/24-storage.md): each person's space (default 2 GB), each project's (default 5 GB) and the
 * organization's total; an admin sets the defaults and one person's or one project's own limit. Over a limit an upload
 * is refused with how much is used; files in a project count against the project, not the person.
 */
import { document } from "@aatmiq/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../test/gem-harness";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;
const MB = 1024 * 1024;

d("storage limits", () => {
  let h: Harness;
  let projectId = "";
  const small = { name: "notes.txt", type: "text/plain", data: Buffer.from("Switching frequency is 300 kHz.") };
  /** A large file already kept, without uploading megabytes. */
  const kept = (sizeMb: number, inProject: string | null = null) =>
    h.db.insert(document).values({ workspaceId: h.workspaceId, ownerId: h.ids.alice, projectId: inProject, name: `big-${sizeMb}.pdf`, mimeType: "application/pdf", sizeBytes: sizeMb * MB, storageKey: `test/${Math.random()}`, status: "ready" });
  const mine = (j = h.alice) => h.upload(j, "/api/documents", { workspaceId: h.workspaceId }, small);

  beforeAll(async () => {
    h = await startHarness();
    projectId = (await h.call(h.alice, "POST", "/api/projects", { workspaceId: h.workspaceId, name: "Storage test" })).json.id;
  }, 60_000);
  afterAll(async () => {
    await h?.call(h.owner, "PUT", "/api/admin/storage", { personMb: 2048, projectMb: 5120, orgMb: null });
    await h?.close();
  });

  it("starts with 2 GB per person and 5 GB per project; only admins change it", async () => {
    expect((await h.call(h.alice, "GET", "/api/storage")).json.limitBytes).toBe(2048 * MB);
    expect((await h.call(h.alice, "GET", `/api/projects/${projectId}/storage`)).json.limitBytes).toBe(5120 * MB);
    expect((await h.call(h.bob, "PUT", "/api/admin/storage", { personMb: 99_999 })).status).toBe(403);
    expect((await h.call(h.bob, "GET", "/api/admin/storage")).status).toBe(403);
    expect((await h.call(h.bob, "GET", `/api/projects/${projectId}/storage`)).status).toBe(404);
  });

  it("refuses an upload past the person's space, says how much is used, and an admin can give them more", async () => {
    expect((await h.call(h.owner, "PUT", "/api/admin/storage", { personMb: 10 })).status).toBe(200);
    await kept(10);
    const use = (await h.call(h.alice, "GET", "/api/storage")).json;
    expect(use.usedBytes).toBeGreaterThanOrEqual(10 * MB);
    expect(use.parts.documents).toBeGreaterThanOrEqual(10 * MB);
    const r = await mine();
    expect(r.status).toBe(413);
    expect(r.json.code).toBe("storage_full");
    expect(r.json.error).toMatch(/Your space is full: 10 MB of 10 MB used/);
    // Others aren't affected.
    expect((await mine(h.bob)).status).toBe(200);
    // Their own limit.
    expect((await h.call(h.owner, "PUT", `/api/admin/storage/users/${h.ids.alice}`, { limitMb: 20 })).status).toBe(200);
    expect((await mine()).status).toBe(200);
    expect((await h.call(h.alice, "GET", "/api/storage")).json.limitBytes).toBe(20 * MB);
    // Back to the default.
    expect((await h.call(h.owner, "PUT", `/api/admin/storage/users/${h.ids.alice}`, { limitMb: null })).status).toBe(200);
    expect((await h.call(h.alice, "GET", "/api/storage")).json.limitBytes).toBe(10 * MB);
  });

  it("counts a project's files against the project, not the person", async () => {
    await h.call(h.owner, "PUT", "/api/admin/storage", { personMb: 2048 });
    expect((await h.call(h.owner, "PUT", `/api/admin/storage/projects/${projectId}`, { limitMb: 10 })).status).toBe(200);
    const before = (await h.call(h.alice, "GET", "/api/storage")).json.usedBytes;
    await kept(10, projectId);
    expect((await h.call(h.alice, "GET", "/api/storage")).json.usedBytes).toBe(before);
    expect((await h.call(h.alice, "GET", `/api/projects/${projectId}/storage`)).json.usedBytes).toBeGreaterThanOrEqual(10 * MB);
    const r = await h.upload(h.alice, `/api/projects/${projectId}/sources/upload`, {}, small);
    expect(r.status).toBe(413);
    expect(r.json.error).toMatch(/This project's space is full/);
    const note = await h.call(h.alice, "POST", `/api/projects/${projectId}/sources/note`, { title: "Note", content: "More text", kind: "note" });
    expect(note.status).toBe(413);
    // The person's own space still has room.
    expect((await mine()).status).toBe(200);
  });

  it("Admin → Storage lists who and which projects use the most, and the largest files", async () => {
    const o = (await h.call(h.owner, "GET", "/api/admin/storage")).json;
    expect(o.settings).toMatchObject({ personMb: 2048, projectMb: 5120, orgMb: null });
    expect(o.people[0]).toMatchObject({ id: h.ids.alice });
    expect(o.projects.find((p: { id: string }) => p.id === projectId)).toMatchObject({ limitMb: 10 });
    expect(o.largest[0]).toMatchObject({ sizeBytes: 10 * MB, ownerName: expect.any(String) });
    expect(o.org.usedBytes).toBeGreaterThanOrEqual(20 * MB);
  });

  it("an organization total stops everyone's uploads", async () => {
    expect((await h.call(h.owner, "PUT", "/api/admin/storage", { orgMb: 15 })).status).toBe(200);
    const r = await mine(h.bob);
    expect(r.status).toBe(413);
    expect(r.json.error).toMatch(/Your organization's storage is full/);
    await h.call(h.owner, "PUT", "/api/admin/storage", { orgMb: null });
    expect((await mine(h.bob)).status).toBe(200);
  });
});
