/**
 * What's put right in every written lesson without asking a model (docs/15-gem-ai.md#checked-lessons): faults that
 * have one right answer, so they never depend on a model following an instruction.
 */
import type { LessonContent } from "@aatmiq/db";

type Quiz = NonNullable<LessonContent["quiz"]>;
type Question = Quiz[number];

/* ───────────── Quiz ───────────── */

/** An option that only makes sense beside the others ("All of the above", "Both A and C"): its question keeps its order. */
const POSITIONAL_OPTION = /\b(?:all|any|none|both|either|neither)\s+(?:of\s+)?(?:the\s+)?(?:above|below|these|those|options?|others?)\b|\b(?:above|below) options?\b|\b(?:both|either|neither)?\s*\(?[A-F]\)?\s+(?:and|or|&)\s+\(?[A-F]\)?(?![\w])/i;
/** A position said in words, which can't be rewritten safely. */
const POSITION_WORDS = /\b(?:first|second|third|fourth|last|next|previous)\s+(?:option|answer|choice)\b|(?:^|\s)\([A-F]\)/i;
const LETTERED = /\b(options?|answers?|choices?)\s+\(?([A-F])\)?(?![\w'])/gi;

const mix = <T>(list: T[], rng: () => number): T[] => {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
};

/** The question with its right option at `to`, the others in a random order, and "option B" in its texts following its option. */
function moveAnswer(q: Question, to: number, rng: () => number): Question {
  const others = mix(q.options.map((_, i) => i).filter((i) => i !== q.answer), rng);
  const order = [...others.slice(0, to), q.answer, ...others.slice(to)];
  const now = (s: string) =>
    s.replace(LETTERED, (whole, word: string, letter: string) => {
      const at = order.indexOf(letter.toUpperCase().charCodeAt(0) - 65);
      return at < 0 ? whole : `${word} ${String.fromCharCode(65 + at)}`;
    });
  return { question: now(q.question), options: order.map((i) => q.options[i]!), answer: to, why: now(q.why) };
}

/**
 * The right answers spread evenly over the places. Models put them where they like (28 Dec: 67 of 98 were B, every one
 * in three of the lessons), so a learner could pass without reading.
 */
export function mixQuiz(quiz: Quiz, rng: () => number = Math.random): Quiz {
  const fixed = (q: Question) => q.options.some((o) => POSITIONAL_OPTION.test(o) || /^\s*[A-F][).:]\s/.test(o)) || POSITION_WORDS.test(`${q.why} ${q.question}`);
  // Every place once before any is used again, in a new order each round.
  const rounds = new Map<number, number[]>();
  return quiz.map((q) => {
    if (fixed(q)) return q;
    const n = q.options.length;
    if (!rounds.get(n)?.length) rounds.set(n, mix([...Array(n).keys()], rng));
    return moveAnswer(q, rounds.get(n)!.pop()!, rng);
  });
}

/* ───────────── Text ───────────── */

/** Lines, each with whether it's inside a code block. */
function* textLines(md: string): Generator<{ line: string; code: boolean }> {
  let fence = "";
  for (const line of md.split("\n")) {
    const mark = /^\s*(```+|~~~+)/.exec(line)?.[1] ?? "";
    if (fence) {
      yield { line, code: true };
      if (mark && mark[0] === fence[0] && mark.length >= fence.length) fence = "";
    } else {
      yield { line, code: !!mark };
      fence = mark;
    }
  }
}

const cells = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).length;

/** A Markdown table without its |---| row isn't shown as a table: the row is put in under the first one. */
export function mendTables(md: string): string {
  const out: string[] = [];
  let row = 0;
  for (const { line, code } of textLines(md)) {
    const isRow = !code && /^\s*\|.*\|\s*$/.test(line);
    row = isRow ? row + 1 : 0;
    if (row === 2 && !/^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(line)) out.push(`|${" --- |".repeat(cells(out.at(-1)!))}`);
    out.push(line);
  }
  return out.join("\n");
}

const LONG_PARAGRAPH = 150;
/** Two paragraphs sharing this much of their words are one, reworded here and there. */
const REPEAT = 0.8;

/** Long paragraphs already in `seen` (or earlier in the text), the same or nearly, taken out; `seen` gathers this text's. */
export function withoutRepeats(md: string, seen: string[]): string {
  const out: string[] = [];
  for (const { line, code } of textLines(md)) {
    if (!code && line.trim().length >= LONG_PARAGRAPH && !/^\s*\|/.test(line)) {
      if (seen.some((p) => sameness(p, line) > REPEAT)) {
        if (out.at(-1)?.trim() === "") out.pop();
        continue;
      }
      seen.push(line);
    }
    out.push(line);
  }
  return out.join("\n");
}

/* ───────────── Equations and exercises ───────────── */

const CODE_LIKE = /\*_|_\*|::|\/\/|\bdef\b|^\s*(?:assert|with|import|from|class|return|raise|for|if|@)\b|\b[A-Za-z_]\w*\.[A-Za-z_]\w*\(|\.(?:py|js|ts|toml|ini|json|ya?ml|cfg|txt|c|h|cpp|sh)\b|\[[^\]]*(?:\.\.\.|-)[^\]]*\]\s*$/;

/** Whether an "equation" is one: code and file-name patterns get listed there when a topic has no maths. */
export const isEquation = (expression: string) => !CODE_LIKE.test(expression) && /[=<>≤≥≈≡≠∝→⇒±√∑∫^·×/+*]|\\(?:frac|sqrt|sum|int)/.test(expression);

const words = (s: string) => new Set(s.toLowerCase().match(/[\p{L}\p{N}.]+/gu) ?? []);

/** How much two problems share, 0 to 1. */
export function sameness(a: string, b: string): number {
  const x = words(a);
  const y = words(b);
  const both = [...x].filter((w) => y.has(w)).length;
  return both / Math.max(1, x.size + y.size - both);
}
const numbers = (s: string) => new Set(s.match(/\d+(?:\.\d+)?/g) ?? []);
/** An exercise that's the same problem again: nearly the same words, and no figures of its own (the same task with other numbers is practice). */
export function isCopy(problem: string, of: string): boolean {
  if (sameness(problem, of) <= 0.75) return false;
  const [a, b] = [numbers(problem), numbers(of)];
  return [...a].every((n) => b.has(n)) || [...b].every((n) => a.has(n));
}

/**
 * A written lesson with all of that put right. `earlier`: the texts of the course's other lessons, whose paragraphs it
 * mustn't repeat (28 Dec: one passage, pasted from the course's key facts, stood twice in each of two lessons).
 * `rng` null: the quiz keeps its order (someone may be answering it).
 */
export function tidyLesson(l: LessonContent, earlier: string[] = [], rng: (() => number) | null = Math.random): LessonContent {
  const seen = earlier.flatMap((t) => [...textLines(t)].filter((x) => !x.code && x.line.trim().length >= LONG_PARAGRAPH).map((x) => x.line));
  const theory = mendTables(withoutRepeats(l.theory, seen));
  const explained = mendTables(withoutRepeats(l.explanation, seen));
  const example = `${l.workedExample.problem} ${l.workedExample.given.join(" ")}`;
  const exercises: NonNullable<LessonContent["exercises"]> = [];
  for (const x of l.exercises ?? []) if (![example, ...exercises.map((e) => e.problem)].some((p) => isCopy(x.problem, p))) exercises.push(x);
  return {
    ...l,
    // Never emptied: a part that was all repetition is left for the check.
    theory: theory.trim().length >= 20 ? theory : l.theory,
    explanation: explained.trim().length >= 40 ? explained : l.explanation,
    equations: l.equations.filter((e) => isEquation(e.expression)),
    exercises: exercises.length ? exercises : l.exercises,
    quiz: rng ? mixQuiz(l.quiz ?? [], rng) : l.quiz,
  };
}
