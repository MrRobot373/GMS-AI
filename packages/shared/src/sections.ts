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

/** "[picture 2]": where an answer places a picture show_picture found. */
export const PICTURE_MARK = /\[picture (\d{1,2})\]/gi;
