/**
 * A Markdown text cut at its headings. The API plans a lesson's pictures by these sections and the reader places them by
 * the same ones, so both must cut the same way (docs/15-gem-ai.md#pictures).
 */
export interface MarkdownSection {
  /** The heading's words, without #s and trailing #s; null before the first heading. */
  heading: string | null;
  /** The section with its heading line, exactly as written. */
  text: string;
}

const HEADING = /^ {0,3}#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** Cut at every heading outside a code block. Joined with "\n", the sections give the text back. */
export function markdownSections(markdown: string): MarkdownSection[] {
  const out: { heading: string | null; lines: string[] }[] = [{ heading: null, lines: [] }];
  let fence = "";
  for (const line of markdown.split("\n")) {
    const mark = FENCE.exec(line)?.[1];
    // A block closes with the same character, at least as many of them, and nothing after.
    if (mark && !fence) fence = mark;
    else if (mark && mark[0] === fence[0] && mark.length >= fence.length && !line.trim().slice(mark.length).trim()) fence = "";
    const h = !fence && !mark ? HEADING.exec(line) : null;
    if (h) out.push({ heading: h[1]!.trim(), lines: [line] });
    else out.at(-1)!.lines.push(line);
  }
  return out.filter((s) => s.heading !== null || s.lines.some((l) => l.trim())).map((s) => ({ heading: s.heading, text: s.lines.join("\n") }));
}

/**
 * Where a picture goes in a section: after its first plain paragraph, so the words introduce it. A section that opens
 * with something else (a list, a table, code, a formula) has it at its end.
 */
export function splitForPicture(text: string): [string, string] {
  const lines = text.split("\n");
  let i = 0;
  const blank = () => i < lines.length && !lines[i]!.trim();
  while (blank()) i++;
  if (i < lines.length && HEADING.test(lines[i]!)) i++;
  while (blank()) i++;
  const first = lines[i] ?? "";
  if (!first.trim() || /^\s*([-*+>|]|\d+[.)]\s|`{3}|~{3}|\$\$|\\\[|<)/.test(first) || /^ {4}/.test(first)) return [text, ""];
  const start = i;
  while (i < lines.length && lines[i]!.trim()) i++;
  // A paragraph that runs into a list, code or a display formula isn't plain.
  if (lines.slice(start, i).some((l) => /^\s*([-*+]\s|\d+[.)]\s|\||`{3}|~{3})|\$\$|\\\[/.test(l))) return [text, ""];
  return [lines.slice(0, i).join("\n"), lines.slice(i).join("\n")];
}

/* ───────────── Pictures in an answer ───────────── */

/** How an answer shows pictures: one large, one beside the next paragraph, several of a subject, or things side by side. */
export const PICTURE_LAYOUTS = ["one", "side", "gallery", "compare"] as const;
export type PictureLayout = (typeof PICTURE_LAYOUTS)[number];

/** "[[pictures: gallery | Tesla Model 3 dashboard]]": where the model wants pictures, and of what. The app finds them. */
export interface PictureMark {
  /** As written: the found pictures are kept under it. */
  mark: string;
  layout: PictureLayout;
  /** One search; for compare, one per thing compared (at most 3). */
  queries: string[];
}

const MARK = /\[\[pictures?:([^[\]\n]{2,400})\]\]/gi;

function readMark(mark: string, inside: string): PictureMark {
  const parts = inside.split("|").map((x) => x.trim()).filter(Boolean);
  const named = PICTURE_LAYOUTS.find((l) => l === parts[0]?.toLowerCase());
  const queries = (named ? parts.slice(1) : parts).map((q) => q.slice(0, 120));
  if (named === "compare" && queries.length > 1) return { mark, layout: "compare", queries: queries.slice(0, 3) };
  return { mark, layout: !named || named === "compare" ? "one" : named, queries: queries.slice(0, 1) };
}

/** An answer cut at its picture marks, in order. Marks inside a code block are left as text. */
export function splitPictures(text: string): (string | PictureMark)[] {
  const out: (string | PictureMark)[] = [];
  let plain = "";
  let fence = "";
  for (const [i, line] of text.split("\n").entries()) {
    if (i) plain += "\n";
    const f = FENCE.exec(line)?.[1];
    if (f && !fence) fence = f;
    else if (f && f[0] === fence[0] && f.length >= fence.length && !line.trim().slice(f.length).trim()) fence = "";
    if (fence || f) {
      plain += line;
      continue;
    }
    let at = 0;
    for (const m of line.matchAll(MARK)) {
      out.push(plain + line.slice(at, m.index), readMark(m[0], m[1]!));
      plain = "";
      at = m.index + m[0].length;
    }
    plain += line.slice(at);
  }
  out.push(plain);
  return out.filter((x) => typeof x !== "string" || x);
}

/** An answer's words alone (to copy, or for the next answer's context); `as` can say something in a mark's place. */
export function withoutPictures(text: string, as: (m: PictureMark) => string = () => ""): string {
  const parts = splitPictures(text);
  return parts.some((x) => typeof x !== "string") ? parts.map((x) => (typeof x === "string" ? x : as(x))).join("").replace(/\n{3,}/g, "\n\n") : text;
}
