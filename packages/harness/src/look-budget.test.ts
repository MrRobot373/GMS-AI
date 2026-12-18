/** A page that works isn't inspected forever: past the budget each look carries a reminder; using the page doesn't count. */
import { describe, expect, it } from "vitest";
import { browserTools, LOOK_BUDGET } from "../work-plugin/browser.mjs";

type Def = { name: string; execute: (args: unknown, exec: { signal?: AbortSignal }) => Promise<{ text: string }> };

describe("browser look budget", () => {
  it("adds a reminder only after the budget of looks, and not for clicks", async () => {
    const defs = browserTools((d) => d, async () => ({ text: "ok", url: "x", title: "t", elements: [], errors: [], value: 1 })) as Def[];
    const by = (n: string) => defs.find((d) => d.name === n)!;
    for (let i = 0; i < 20; i++) expect((await by("browser_click").execute({ element: 1 }, {})).text).not.toMatch(/inspected pages/);
    for (let i = 1; i <= LOOK_BUDGET; i++) expect((await by("browser_eval").execute({ expression: "1" }, {})).text).not.toMatch(/inspected pages/);
    expect((await by("browser_screenshot").execute({}, {})).text).toMatch(new RegExp(`inspected pages ${LOOK_BUDGET + 1} times`));
  });
});
