/**
 * Learning is hidden unless the server sets LEARNING_ENABLED=true: /api/me leaves it out (so the sidebar and admin
 * switches don't show it), its API refuses, and unfinished lessons wait. The code and the courses stay.
 */
import { course, eq } from "@aatmiq/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../test/gem-harness";
import { loadConfig } from "./config";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

describe("LEARNING_ENABLED", () => {
  const base = { DATABASE_URL: "postgres://x/y", APP_SECRET: "s".repeat(40), APP_URL: "http://localhost:3000" };
  it("is off unless set to true", () => {
    expect(loadConfig(base).learningEnabled).toBe(false);
    expect(loadConfig({ ...base, LEARNING_ENABLED: "false" }).learningEnabled).toBe(false);
    expect(loadConfig({ ...base, LEARNING_ENABLED: "true" }).learningEnabled).toBe(true);
  });
});

d("Learning hidden on this server", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ learningEnabled: false });
  }, 60_000);
  afterAll(async () => h?.close());

  it("leaves Learning out of what the page is told, and keeps the other modules", async () => {
    const me = (await h.call(h.owner, "GET", "/api/me")).json;
    expect(me.learningEnabled).toBe(false);
    expect(me.gem.modules).toMatchObject({ learning: false, calculators: true, knowledge: true });
    for (const w of me.workspaces) expect(w.sections).not.toContain("learning");
  });

  it("refuses Learning's API, even for the owner, and keeps the course", async () => {
    const [c] = await h.db.insert(course).values({ workspaceId: h.workspaceId, userId: h.ids.owner, title: "Kept", topic: "Kept", level: "basic", status: "ready" }).returning({ id: course.id });
    expect((await h.call(h.owner, "GET", `/api/learning/courses?workspaceId=${h.workspaceId}`)).status).toBe(403);
    expect((await h.call(h.owner, "GET", `/api/learning/courses/${c!.id}`)).status).toBe(403);
    expect((await h.call(h.owner, "DELETE", `/api/learning/courses/${c!.id}`)).status).toBe(403);
    expect(await h.db.select({ t: course.title }).from(course).where(eq(course.id, c!.id))).toEqual([{ t: "Kept" }]);
  });
});
