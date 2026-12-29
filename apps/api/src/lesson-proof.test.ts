/** What's put right in every lesson without a model (lesson-tidy.ts), and what's tried out before a check (lesson-proof.ts). */
import type { LessonContent } from "@aatmiq/db";
import { describe, expect, it } from "vitest";
import { addedLines, disputes, hasPython, judgeRun, programsSchema, proofBlock, settle, solvedSchema, solveMessages, type Program } from "./services/lesson-proof";
import { isCopy, isEquation, mendTables, mixQuiz, tidyLesson, withoutRepeats } from "./services/lesson-tidy";

const question = (n: number, answer = 1) => ({ question: `Question ${n}?`, options: [`a${n}`, `b${n}`, `c${n}`, `d${n}`], answer, why: "Because." });
const lesson = (over: Partial<LessonContent> = {}): LessonContent => ({
  title: "T",
  objectives: ["o"],
  prerequisites: [],
  theory: "Some theory about the thing.",
  explanation: "An explanation long enough to be kept as it is.",
  equations: [],
  workedExample: { problem: "Find I for 12 V and 4 Ω.", given: [], steps: ["12 / 4"], answer: "3 A" },
  diagrams: [],
  commonMistakes: ["m"],
  videoQueries: [],
  references: [],
  takeaways: ["t"],
  quiz: [1, 2, 3, 4, 5].map((n) => question(n)),
  exercises: [],
  ...over,
});

describe("lesson-tidy", () => {
  it("spreads the right answers evenly, each still the same option", () => {
    const quiz = Array.from({ length: 40 }, (_, i) => question(i));
    const mixed = mixQuiz(quiz);
    const at = [0, 0, 0, 0];
    mixed.forEach((q, i) => {
      at[q.answer]!++;
      expect(q.options[q.answer]).toBe(`b${i}`);
      expect([...q.options].sort()).toEqual(quiz[i]!.options);
    });
    expect(at).toEqual([10, 10, 10, 10]);
  });

  it("letters in the explanation follow their options; options that name each other stay where they are", () => {
    const q = { ...question(1), why: "Option B is right; option D is tempting." };
    for (let k = 0; k < 20; k++) {
      const [m] = mixQuiz([q]);
      const [, right, tempting] = /Option ([A-D]) is right; option ([A-D]) is/.exec(m!.why)!;
      expect(m!.options[right!.charCodeAt(0) - 65]).toBe("b1");
      expect(m!.options[tempting!.charCodeAt(0) - 65]).toBe("d1");
    }
    for (const last of ["All of the above", "Any of the above", "Both A and C", "None of these"]) {
      const fixed = { ...question(1), options: ["x", "y", "z", last] };
      expect(mixQuiz([fixed])).toEqual([fixed]);
    }
  });

  it("puts the missing row into a table, and leaves whole tables and code alone", () => {
    expect(mendTables("Text\n| A | B |\n| 1 | 2 |\n| 3 | 4 |\nEnd")).toBe("Text\n| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\nEnd");
    for (const same of ["| A | B |\n|---|:--:|\n| 1 | 2 |", "```\n| a | b |\n| c | d |\n```", "| only one row |"]) expect(mendTables(same)).toBe(same);
  });

  it("a long paragraph is there once, reworded or not, also across the course's lessons", () => {
    const long = "A zonal architecture groups the functions of a vehicle by where they are rather than by what they do, which shortens the wiring harness and lets a few zonal controllers replace many separate control units in the car.";
    const l = tidyLesson(lesson({ theory: `Start.\n\n${long}`, explanation: `Why it's done this way, step by step, in practice.\n\n${long.replace("many separate", "lots of separate")}\n\nEnd.` }));
    expect(l.theory).toContain(long);
    expect(l.explanation).toBe("Why it's done this way, step by step, in practice.\n\nEnd.");
    expect(tidyLesson(lesson({ theory: `Something new about zones here.\n\n${long}` }), [long]).theory).toBe("Something new about zones here.");
    expect(withoutRepeats(`${long}\n\`\`\`\n${long}\n\`\`\``, [])).toBe(`${long}\n\`\`\`\n${long}\n\`\`\``);
  });

  it("knows an equation from code and file names", () => {
    for (const e of ["V = I·R", "TTC = d / v_rel", "I = k * ΔT^0.44 * (δ * w)^0.725", "f_d = 2 v / λ", "\\frac{V}{R}"]) expect([e, isEquation(e)]).toEqual([e, true]);
    for (const e of ["test_*.py", "tests/test_calc.py::test_speed", "assert condition", "pytest.approx(expected)", "teardown runs in reverse order of setup", "with pytest.raises(ExceptionType):", "test_name[value1-value2-...]"]) expect([e, isEquation(e)]).toEqual([e, false]);
  });

  it("an exercise that's the worked example again goes; one with other numbers stays", () => {
    const example = "A vehicle has 2 cameras at 8 Mbps each and 12 sensors at 0.1 Mbps each. Estimate the total bandwidth demand of the backbone.";
    expect(isCopy(example, example)).toBe(true);
    expect(isCopy(example.replace("2 cameras at 8", "4 cameras at 25"), example)).toBe(false);
    const x = (problem: string) => ({ problem, hint: "", solution: "Add them up." });
    const other = x("Why does a zonal layout need less wiring than one unit per function?");
    expect(tidyLesson(lesson({ workedExample: { problem: example, given: [], steps: ["s"], answer: "17.2 Mbps" }, exercises: [x(example), other] })).exercises).toEqual([other]);
  });
});

describe("lesson-proof", () => {
  const program = (over: Partial<Program> = {}): Program => ({ label: "Example", files: [{ path: "src/calc.py", content: "x = 1" }, { path: "tests/test_calc.py", content: "import calc" }], run: "pytest", args: [], fails: false, claims: "", ...over });

  it("asks for the answers without giving them away", () => {
    const l = lesson({ quiz: [{ ...question(1), why: "SECRET why" }], exercises: [{ problem: "An exercise to solve.", hint: "SECRET hint", solution: "SECRET solution" }] });
    l.workedExample = { problem: "Find I.", given: ["R = 4 Ω"], steps: ["SECRET step"], answer: "SECRET answer" };
    const text = JSON.stringify(solveMessages({ topic: "Ohm", lesson: l }));
    expect(text).not.toMatch(/SECRET/);
    expect(text).toMatch(/Question 1: Question 1\?/);
    expect(text).toMatch(/Problem 2: An exercise to solve/);
  });

  it("a key is in doubt when another option is right too, or another one is", () => {
    const s = solvedSchema.parse({ quiz: [{ n: 1, right: [1] }, { n: 2, right: [1, 2], why: "both are found" }, { n: 3, right: [0] }, { n: 4, right: [], depends: true }, { n: 5, right: [] }, { bad: true }] });
    expect(disputes(lesson(), s).map((d) => [d.i, d.right])).toEqual([[1, [1, 2]], [2, [0]], [4, []]]);
  });

  it("reads a solver's reply however it writes its numbers", () => {
    const s = solvedSchema.parse({ quiz: [{ n: "Question 2", right: 1, why: null }], problems: [{ n: "Problem 1", values: [{ what: "I", expression: 3, unit: null }, { what: "P", expression: "12 * 3" }], answer: ["3 A", "36 W"] }] });
    expect(s.quiz).toEqual([{ n: 2, right: [1], depends: false, why: "" }]);
    expect(s.problems[0]!.values.map((v) => [v.expression, v.unit])).toEqual([["3", ""], ["12 * 3", ""]]);
    expect(s.problems[0]!.answer).toBe('["3 A","36 W"]');
  });

  it("judges a run: the lesson's own missing module is its fault, a library this server lacks isn't", () => {
    expect(judgeRun(program(), { code: 2, text: "E   ModuleNotFoundError: No module named 'calc'" }).ok).toBe(false);
    expect(judgeRun(program(), { code: 2, text: "E   ModuleNotFoundError: No module named 'torch'" }).ok).toBeNull();
    expect(judgeRun(program({ claims: "4 passed, 1 deselected" }), { code: 0, text: "==== 4 passed, 1 deselected in 0.1s ====" }).ok).toBe(true);
    expect(judgeRun(program({ claims: "4 passed" }), { code: 0, text: "==== 3 passed in 0.1s ====" }).ok).toBe(false);
    expect(judgeRun(program({ fails: true }), { code: 1, text: "==== 1 failed in 0.1s ====" }).ok).toBe(true);
    expect(judgeRun(program({ fails: true }), { code: 0, text: "==== 1 passed in 0.1s ====" }).ok).toBe(false);
  });

  it("never writes outside its folder, and tells the lines the lesson doesn't have", () => {
    const files = (path: string) => programsSchema.parse({ programs: [{ label: "x", files: [{ path, content: "" }], run: "python" }] }).programs.length;
    expect(["../x.py", "/etc/x", "C:/x.py", "a/../../x.py", "~/x"].map(files)).toEqual([0, 0, 0, 0, 0]);
    expect(files("src/a.py")).toBe(1);
    const l = lesson({ theory: "```python\ndef f():\n    return 1\n```" });
    expect(addedLines(program({ files: [{ path: "a.py", content: "import math\ndef f():\n    return 1" }] }), l)).toEqual(["import math"]);
    expect(hasPython(l)).toBe(true);
    expect(hasPython(lesson())).toBe(false);
  });

  it("tells the checker what came of it, the arithmetic worked out", () => {
    const solved = solvedSchema.parse({ problems: [{ n: 1, values: [{ what: "width", expression: "(1 / (0.048 * 10^0.44))^(1/0.725) / 1.37", unit: "mil" }] }] });
    const text = proofBlock({ solved, disputed: [{ i: 2, right: [0, 1], why: "Both are found." }], ran: [{ label: "Main", ok: false, detail: "boom" }] }).join("\n");
    expect(text).toMatch(/= 11\.89\d* mil/);
    expect(text).toMatch(/Question 3: right in their view: option 0, option 1/);
    expect(text).toMatch(/Main: DID NOT come out/);
    expect(proofBlock({ solved: null, disputed: [], ran: [] })).toEqual([]);
  });

  it("a question still in doubt goes; with too few left it stays, marked", () => {
    const p = { solved: null, disputed: [{ i: 1, right: [0], why: "" }], ran: [{ label: "Main", ok: false, detail: "" }] };
    const r = settle(lesson(), p);
    expect(r.lesson.quiz!.map((q) => q.question)).toEqual(["Question 1?", "Question 3?", "Question 4?", "Question 5?"]);
    expect(r.issues.map((i) => [i.part, "open" in i])).toEqual([["quiz", false], ["other", true]]);
    const few = settle(lesson({ quiz: [question(1), question(2), question(3)] }), p);
    expect(few.lesson.quiz).toHaveLength(3);
    expect(few.issues[0]).toMatchObject({ part: "quiz", open: true });
  });
});
