/**
 * A task deleting what it made itself a moment ago (the org-task run: Work AI asked before `Remove-Item led_toggle.c` and
 * before removing its own screenshots folder) needs no one. Anything older, elsewhere or named by a pattern still asks.
 */
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { withoutOwnDeletes } from "./policy";
import type { Confine } from "./types";

let work: string;
let confine: Confine;
let since: number;

beforeAll(async () => {
  const base = await mkdtemp(join(tmpdir(), "aatmiq-own-del-"));
  work = join(base, "work");
  await mkdir(work, { recursive: true });
  await writeFile(join(work, "old.txt"), "the person's file");
  await new Promise((r) => setTimeout(r, 30));
  since = Date.now();
  await new Promise((r) => setTimeout(r, 30));
  await writeFile(join(work, "led_toggle.c"), "int main(){}");
  await mkdir(join(work, "screenshots", "a"), { recursive: true });
  await writeFile(join(work, "screenshots", "a", "1.png"), "x");
  await writeFile(join(work, "screenshots", "2.png"), "x");
  await mkdir(join(base, "elsewhere"));
  await writeFile(join(base, "elsewhere", "new.txt"), "x");
  confine = { roots: [work], protected: [], system: [] };
});

describe("deleting the task's own new files", () => {
  it("lets a delete of files made since the start run, and keeps the rest of the command", () => {
    expect(withoutOwnDeletes("Remove-Item led_toggle.c", confine, since)).toBe("");
    expect(withoutOwnDeletes("rm -f led_toggle.c", confine, since)).toBe("");
    expect(withoutOwnDeletes("Get-ChildItem screenshots | Select-Object Name, Length; Remove-Item -Recurse -Force screenshots; Get-ChildItem -Force", confine, since)).toBe(
      "Get-ChildItem screenshots; Select-Object Name, Length; Get-ChildItem -Force",
    );
    expect(withoutOwnDeletes(`Remove-Item -Path "${join(work, "led_toggle.c")}" -ErrorAction SilentlyContinue`, confine, since)).toBe("");
    expect(withoutOwnDeletes("rm gone-already.txt", confine, since)).toBe("");
  });

  it("still asks for anything older, elsewhere, the folder itself, or named by a pattern", () => {
    for (const cmd of [
      "Remove-Item old.txt",
      "rm led_toggle.c old.txt",
      "Remove-Item -Recurse -Force .",
      `Remove-Item "${work}"`,
      "rm ../elsewhere/new.txt",
      "Remove-Item *.c",
      "Remove-Item $f",
      "rm -rf ~/x",
      "Remove-Item -Include *.c -Recurse screenshots",
      'Remove-Item "a; b"',
      "ls",
    ])
      expect(withoutOwnDeletes(cmd, confine, since), cmd).toBeNull();
    expect(withoutOwnDeletes("Remove-Item led_toggle.c", { roots: [], protected: [], system: [] }, since)).toBeNull();
  });
});
