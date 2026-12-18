/**
 * The Files page's "Made by AI" (GET /api/files/ai, routes/work.ts): the files Python made in a person's chats (and
 * their Work AI tasks), newest first, each with its chat; nobody else's.
 */
import { message } from "@aatmiq/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../test/gem-harness";

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;

d("made by AI", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness();
  }, 60_000);
  afterAll(async () => h?.close());

  it("lists the files Python made in the person's chats, once each, and none of anyone else's", async () => {
    const chatId = (await h.call(h.alice, "POST", "/api/chats", { workspaceId: h.workspaceId })).json.id as string;
    const answer = (files: { path: string; size: number }[]) => h.db.insert(message).values({ chatId, role: "assistant", content: "Done.", files });
    await answer([{ path: "charts/load.png", size: 2048 }]);
    await answer([{ path: "charts/load.png", size: 2048 }, { path: "report.xlsx", size: 9000 }]);
    const mine = await h.call(h.alice, "GET", `/api/files/ai?workspaceId=${h.workspaceId}`);
    expect(mine.status).toBe(200);
    const chats = mine.json.items.filter((i: { source: string }) => i.source === "chat");
    expect(chats.map((i: { path: string }) => i.path).sort()).toEqual(["charts/load.png", "report.xlsx"]);
    expect(chats[0]).toMatchObject({ id: chatId, title: expect.any(String), projectId: null });
    const theirs = await h.call(h.bob, "GET", `/api/files/ai?workspaceId=${h.workspaceId}`);
    expect(theirs.json.items.filter((i: { id: string }) => i.id === chatId)).toEqual([]);
  });
});
