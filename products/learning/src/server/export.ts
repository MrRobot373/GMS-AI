/**
 * A course as a file: Word (.docx) and Markdown, built here from the saved lessons, with nothing sent anywhere. PDF is
 * the print view in the browser (app/courses/[id]/print), which renders the maths properly. In Word, a formula keeps
 * its LaTeX source in a maths font: readable, exact and editable, where a half-converted equation would not be.
 */
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  LevelFormat,
  Packer,
  PageBreak,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from "docx";
import { marked, type Token, type Tokens } from "marked";
import type { CourseFacts, CourseOutline, LessonContent, LessonSources, LessonVideo } from "@/engine/types";
import { getDb, json } from "./db";
import { HttpError } from "./http";

const MONO = "Consolas";
const MATH = "Cambria Math";
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

type Style = { bold?: boolean; italics?: boolean; strike?: boolean; code?: boolean };

function decode(s: string) {
  return s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function inline(tokens: Token[] | undefined, style: Style = {}): ParagraphChild[] {
  const out: ParagraphChild[] = [];
  for (const t of tokens ?? []) {
    switch (t.type) {
      case "strong":
        out.push(...inline((t as Tokens.Strong).tokens, { ...style, bold: true }));
        break;
      case "em":
        out.push(...inline((t as Tokens.Em).tokens, { ...style, italics: true }));
        break;
      case "del":
        out.push(...inline((t as Tokens.Del).tokens, { ...style, strike: true }));
        break;
      case "codespan": {
        const text = decode((t as Tokens.Codespan).text);
        const math = /^§([\s\S]*)§$/.exec(text);
        out.push(math ? new TextRun({ text: math[1]!, font: MATH, italics: style.italics, bold: style.bold }) : new TextRun({ text, font: MONO, shading: { type: ShadingType.CLEAR, fill: "EEEEEE", color: "auto" } }));
        break;
      }
      case "br":
        out.push(new TextRun({ text: "", break: 1 }));
        break;
      case "link": {
        const l = t as Tokens.Link;
        // In-app citation anchors ("#cite-1") are plain text in a document.
        if (!/^https?:|^mailto:/.test(l.href)) {
          out.push(...inline(l.tokens, style));
          break;
        }
        out.push(new ExternalHyperlink({ link: l.href, children: [new TextRun({ text: decode(l.text), style: "Hyperlink", ...style })] }));
        break;
      }
      case "text": {
        const tx = t as Tokens.Text;
        if (tx.tokens?.length) out.push(...inline(tx.tokens, style));
        else out.push(new TextRun({ text: decode(tx.text), bold: style.bold, italics: style.italics, strike: style.strike }));
        break;
      }
      case "escape":
        out.push(new TextRun({ text: decode((t as Tokens.Escape).text), ...style }));
        break;
      default:
        if ("text" in t && typeof t.text === "string") out.push(new TextRun({ text: decode(t.text), ...style }));
    }
  }
  return out;
}

function blocks(tokens: Token[], depth = 0, quote = false): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  const para = (children: ParagraphChild[], extra: Partial<ConstructorParameters<typeof Paragraph>[0] & object> = {}) =>
    new Paragraph({
      children,
      spacing: { after: 120 },
      ...(quote ? { indent: { left: 360 }, border: { left: { style: BorderStyle.SINGLE, size: 12, color: "BBBBBB", space: 8 } } } : {}),
      ...extra,
    });
  for (const t of tokens) {
    switch (t.type) {
      case "heading": {
        const h = t as Tokens.Heading;
        out.push(new Paragraph({ heading: HEADINGS[Math.min(h.depth, 6) - 1], children: inline(h.tokens), spacing: { before: 200, after: 100 } }));
        break;
      }
      case "paragraph":
        out.push(para(inline((t as Tokens.Paragraph).tokens)));
        break;
      case "text":
        out.push(para(inline((t as Tokens.Text).tokens ?? [t])));
        break;
      case "code": {
        if ((t as Tokens.Code).lang === "math") {
          out.push(new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 80, after: 160 }, children: [new TextRun({ text: (t as Tokens.Code).text, font: MATH })] }));
          break;
        }
        const lines = (t as Tokens.Code).text.split("\n");
        out.push(
          new Paragraph({
            shading: { type: ShadingType.CLEAR, fill: "F4F4F4", color: "auto" },
            spacing: { after: 160 },
            children: lines.map((line, i) => new TextRun({ text: line, font: MONO, size: 18, break: i > 0 ? 1 : 0 })),
          }),
        );
        break;
      }
      case "blockquote":
        out.push(...blocks((t as Tokens.Blockquote).tokens, depth, true));
        break;
      case "list": {
        const l = t as Tokens.List;
        for (const item of l.items) {
          const [first, ...rest] = item.tokens;
          const firstChildren = first && (first.type === "text" || first.type === "paragraph") ? inline((first as Tokens.Text).tokens ?? [first]) : [];
          out.push(
            new Paragraph({
              children: [...(item.task ? [new TextRun(item.checked ? "☑ " : "☐ ")] : []), ...firstChildren],
              ...(l.ordered ? { numbering: { reference: "numbers", level: Math.min(depth, 5) } } : { bullet: { level: Math.min(depth, 5) } }),
              spacing: { after: 60 },
            }),
          );
          const restTokens = firstChildren.length ? rest : item.tokens;
          for (const sub of restTokens) {
            if (sub.type === "list") out.push(...blocks([sub], depth + 1, quote));
            else out.push(...blocks([sub], depth, quote));
          }
        }
        break;
      }
      case "table": {
        const tb = t as Tokens.Table;
        const cell = (c: Tokens.TableCell, header: boolean) =>
          new TableCell({
            children: [new Paragraph({ children: inline(c.tokens, header ? { bold: true } : {}) })],
            shading: header ? { type: ShadingType.CLEAR, fill: "EFEFEF", color: "auto" } : undefined,
          });
        out.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [new TableRow({ tableHeader: true, children: tb.header.map((c) => cell(c, true)) }), ...tb.rows.map((r) => new TableRow({ children: r.map((c) => cell(c, false)) }))],
          }),
          new Paragraph({ children: [], spacing: { after: 120 } }),
        );
        break;
      }
      case "hr":
        out.push(new Paragraph({ children: [], border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 1 } }, spacing: { after: 120 } }));
        break;
      case "space":
        break;
      default:
        if ("text" in t && typeof t.text === "string") out.push(para([new TextRun(decode(t.text))]));
    }
  }
  return out;
}

export function markdownToDocxBlocks(md: string) {
  return blocks(marked.lexer(mathAware(md)));
}


/** Inline $…$ and display $$…$$ maths, written as LaTeX in the maths font. */
function mathAware(md: string): string {
  // marked doesn't know maths: display maths becomes a fenced block of its own kind, inline maths a code span we restyle.
  return md
    .replace(/\$\$([\s\S]+?)\$\$/g, (_, m: string) => `\n\n\`\`\`math\n${m.trim()}\n\`\`\`\n\n`)
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, m: string) => `\n\n\`\`\`math\n${m.trim()}\n\`\`\`\n\n`)
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, m: string) => `\`§${m.trim()}§\``)
    .replace(/(^|[^\\$])\$([^$\n]+?)\$(?!\d)/g, (_, pre: string, m: string) => `${pre}\`§${m.trim()}§\``);
}

export interface ExportLesson {
  ordinal: number;
  module: number;
  content: LessonContent;
  sources: LessonSources | null;
  videos: LessonVideo[];
}

export interface ExportCourse {
  title: string;
  topic: string;
  level: string;
  description: string | null;
  outline: CourseOutline;
  facts: CourseFacts | null;
  lessons: ExportLesson[];
  exportedAt: string;
}

const LEVEL_NAMES: Record<string, string> = { basic: "Basic", intermediate: "Intermediate", advanced: "Advanced", full: "Beginner to advanced" };

/* ───────────── Markdown ───────────── */

export function courseToMarkdown(c: ExportCourse): string {
  const out: string[] = [];
  const push = (...lines: string[]) => out.push(...lines);
  push(`# ${c.title}`, "", `*${LEVEL_NAMES[c.level] ?? c.level} course on ${c.topic}. Written by Learning AI; exported ${c.exportedAt.slice(0, 10)}.*`, "");
  if (c.description) push(c.description, "");
  if (c.outline.prerequisites.length) push("**Prerequisites:** " + c.outline.prerequisites.join("; "), "");
  push("## Contents", "");
  let n = 0;
  c.outline.modules.forEach((m, mi) => {
    push(`${mi + 1}. **${m.title}**`);
    for (const l of m.lessons) push(`   ${++n}. ${l.title}`);
  });
  push("");
  if (c.facts?.facts.length) {
    push("## Key facts", "", ...c.facts.facts.map((f, i) => `${i + 1}. ${f.fact}`), "");
    if (c.facts.misconceptions.length) push("### Common misconceptions", "", ...c.facts.misconceptions.flatMap((m) => [`- ~~${m.wrong}~~`, `  ${m.right}`]), "");
  }
  for (const l of c.lessons) {
    const x = l.content;
    push("---", "", `## Lesson ${l.ordinal + 1}. ${x.title}`, "");
    push("**You'll be able to:**", "", ...x.objectives.map((o) => `- ${o}`), "");
    if (x.prerequisites.length) push(`**Before you start:** ${x.prerequisites.join("; ")}`, "");
    push("### Theory", "", x.theory, "", "### Explanation", "", x.explanation, "");
    if (x.equations.length) {
      push("### Equations and units", "");
      for (const e of x.equations) {
        push(`**${e.name}**`, "", "$$", e.latex || e.expression, "$$", "");
        if (e.symbols.length) push("| Symbol | Meaning | Unit |", "|---|---|---|", ...e.symbols.map((s) => `| ${s.symbol} | ${s.meaning} | ${s.unit || "—"} |`), "");
        push(`*Applies when:* ${e.validity}`, "");
      }
    }
    push("### Worked example", "", x.workedExample.problem, "");
    if (x.workedExample.given.length) push("**Given:**", "", ...x.workedExample.given.map((g) => `- ${g}`), "");
    push(...x.workedExample.steps.map((s, i) => `${i + 1}. ${s}`), "", `**Answer:** ${x.workedExample.answer}`, "");
    if (x.exercises.length) {
      push("### Practice exercises", "");
      x.exercises.forEach((e, i) => push(`**Exercise ${i + 1}.** ${e.problem}`, "", ...(e.hint ? [`*Hint:* ${e.hint}`, ""] : []), `<details><summary>Solution</summary>`, "", e.solution, "", "</details>", ""));
    }
    if (x.diagrams.length) push("### Diagrams to look at", "", ...x.diagrams.map((d) => `- **${d.title}**: ${d.description} *Find it in:* ${d.reference}`), "");
    push("### Common mistakes", "", ...x.commonMistakes.map((m) => `- ${m}`), "");
    push("### Takeaways", "", ...x.takeaways.map((k) => `- ${k}`), "");
    if (x.quiz.length) {
      push("### Quiz", "");
      x.quiz.forEach((q, i) => push(`${i + 1}. ${q.question}`, ...q.options.map((o, j) => `   ${String.fromCharCode(97 + j)}) ${o}`), ""));
      push("<details><summary>Answers</summary>", "", ...x.quiz.map((q, i) => `${i + 1}. **${String.fromCharCode(97 + q.answer)})** ${q.why}`), "", "</details>", "");
    }
    if (x.references.length) push("### References", "", ...x.references.map((r) => `- ${r.title}${r.author ? `, ${r.author}` : ""} (${r.kind})${r.note ? `: ${r.note}` : ""}`), "");
    if (l.sources?.sources.length) push("### Sources this lesson was written from", "", ...l.sources.sources.map((s) => `${s.n}. [${s.title}](${s.url})`), "");
    if (l.videos.length) push("### Videos", "", ...l.videos.map((v) => `- [${v.title}](https://www.youtube.com/watch?v=${v.videoId}) · ${v.channel}`), "");
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

/* ───────────── Word ───────────── */

const h = (text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel]) => new Paragraph({ heading: level, children: [new TextRun(text)], spacing: { before: 240, after: 120 } });
const p = (children: ParagraphChild[] | string, extra: Partial<ConstructorParameters<typeof Paragraph>[0] & object> = {}) =>
  new Paragraph({ children: typeof children === "string" ? [new TextRun(children)] : children, spacing: { after: 120 }, ...extra });
const md = (s: string) => markdownToDocxBlocks(s);
const bullet = (s: string) => md(`- ${s}`);
const box = (children: (Paragraph | Table)[], fill: string) =>
  new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [new TableRow({ children: [new TableCell({ children, shading: { type: ShadingType.CLEAR, fill, color: "auto" }, margins: { top: 120, bottom: 120, left: 160, right: 160 } })] })],
  });

export async function courseToDocx(c: ExportCourse): Promise<Buffer> {
  const body: (Paragraph | Table)[] = [];
  body.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(c.title)] }));
  body.push(p([new TextRun({ text: `${LEVEL_NAMES[c.level] ?? c.level} course on ${c.topic}. Written by Learning AI; exported ${c.exportedAt.slice(0, 10)}.`, italics: true, color: "666666" })]));
  if (c.description) body.push(...md(c.description));
  if (c.outline.prerequisites.length) body.push(p([new TextRun({ text: "Prerequisites: ", bold: true }), new TextRun(c.outline.prerequisites.join("; "))]));
  body.push(h("Contents", HeadingLevel.HEADING_1));
  let n = 0;
  c.outline.modules.forEach((m, mi) => {
    body.push(p([new TextRun({ text: `${mi + 1}. ${m.title}`, bold: true })], { spacing: { before: 80, after: 40 } }));
    for (const l of m.lessons) body.push(p(`    ${++n}. ${l.title}`, { spacing: { after: 20 } }));
  });
  if (c.facts?.facts.length) {
    body.push(h("Key facts", HeadingLevel.HEADING_1));
    c.facts.facts.forEach((f, i) => body.push(p(`${i + 1}. ${f.fact}`)));
  }
  for (const l of c.lessons) {
    const x = l.content;
    body.push(new Paragraph({ children: [new PageBreak()] }));
    body.push(h(`Lesson ${l.ordinal + 1}. ${x.title}`, HeadingLevel.HEADING_1));
    body.push(box([p([new TextRun({ text: "You'll be able to", bold: true })]), ...x.objectives.flatMap(bullet)], "F2F7F8"));
    if (x.prerequisites.length) body.push(p([new TextRun({ text: "Before you start: ", bold: true }), new TextRun(x.prerequisites.join("; "))], { spacing: { before: 160, after: 120 } }));
    body.push(h("Theory", HeadingLevel.HEADING_2), ...md(x.theory));
    body.push(h("Explanation", HeadingLevel.HEADING_2), ...md(x.explanation));
    if (x.equations.length) {
      body.push(h("Equations and units", HeadingLevel.HEADING_2));
      for (const e of x.equations) {
        body.push(p([new TextRun({ text: e.name, bold: true })]));
        body.push(p([new TextRun({ text: e.latex || e.expression, font: MATH })], { alignment: AlignmentType.CENTER }));
        if (e.symbols.length) {
          const cell = (t: string, header = false) => new TableCell({ children: [p([new TextRun({ text: t, bold: header })], { spacing: { after: 0 } })], shading: header ? { type: ShadingType.CLEAR, fill: "EFEFEF", color: "auto" } : undefined });
          body.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [new TableRow({ tableHeader: true, children: ["Symbol", "Meaning", "Unit"].map((t) => cell(t, true)) }), ...e.symbols.map((s) => new TableRow({ children: [cell(s.symbol), cell(s.meaning), cell(s.unit || "—")] }))] }));
        }
        body.push(p([new TextRun({ text: "Applies when: ", bold: true, color: "9A4507" }), new TextRun({ text: e.validity, color: "9A4507" })], { spacing: { before: 80, after: 200 } }));
      }
    }
    body.push(h("Worked example", HeadingLevel.HEADING_2), ...md(x.workedExample.problem));
    if (x.workedExample.given.length) body.push(p([new TextRun({ text: "Given", bold: true })]), ...x.workedExample.given.flatMap(bullet));
    body.push(...md(x.workedExample.steps.map((s, i) => `${i + 1}. ${s}`).join("\n")));
    body.push(box(md(`**Answer:** ${x.workedExample.answer}`), "EEF7EE"));
    if (x.exercises.length) {
      body.push(h("Practice exercises", HeadingLevel.HEADING_2));
      x.exercises.forEach((e, i) => {
        body.push(p([new TextRun({ text: `Exercise ${i + 1}`, bold: true })]), ...md(e.problem));
        if (e.hint) body.push(p([new TextRun({ text: "Hint: ", italics: true }), new TextRun({ text: e.hint, italics: true })]));
      });
    }
    if (x.diagrams.length) {
      body.push(h("Diagrams to look at", HeadingLevel.HEADING_2));
      for (const d of x.diagrams) body.push(p([new TextRun({ text: `${d.title}: `, bold: true }), new TextRun(d.description), new TextRun({ text: ` Find it in: ${d.reference}`, italics: true })]));
    }
    body.push(h("Common mistakes", HeadingLevel.HEADING_2), ...x.commonMistakes.flatMap(bullet));
    body.push(h("Takeaways", HeadingLevel.HEADING_2), ...x.takeaways.flatMap(bullet));
    if (x.quiz.length) {
      body.push(h("Quiz", HeadingLevel.HEADING_2));
      x.quiz.forEach((q, i) => {
        body.push(...md(`${i + 1}. ${q.question}`));
        q.options.forEach((o, j) => body.push(p(`      ${String.fromCharCode(97 + j)}) ${o}`, { spacing: { after: 20 } })));
      });
    }
    if (x.references.length) {
      body.push(h("References", HeadingLevel.HEADING_2));
      for (const r of x.references) body.push(...bullet(`${r.title}${r.author ? `, ${r.author}` : ""} (${r.kind})${r.note ? `: ${r.note}` : ""}`));
    }
    if (l.sources?.sources.length) {
      body.push(h("Sources this lesson was written from", HeadingLevel.HEADING_3));
      for (const s of l.sources.sources) body.push(p([new TextRun(`${s.n}. `), new ExternalHyperlink({ link: s.url, children: [new TextRun({ text: s.title, style: "Hyperlink" })] })], { spacing: { after: 40 } }));
    }
    if (l.videos.length) {
      body.push(h("Videos", HeadingLevel.HEADING_3));
      for (const v of l.videos) body.push(p([new ExternalHyperlink({ link: `https://www.youtube.com/watch?v=${v.videoId}`, children: [new TextRun({ text: v.title, style: "Hyperlink" })] }), new TextRun({ text: ` · ${v.channel}`, color: "666666" })], { spacing: { after: 40 } }));
    }
  }
  // The answers, after every lesson: exercises' solutions and the quiz key.
  const answered = c.lessons.filter((l) => l.content.exercises.length || l.content.quiz.length);
  if (answered.length) {
    body.push(new Paragraph({ children: [new PageBreak()] }), h("Solutions and quiz answers", HeadingLevel.HEADING_1));
    for (const l of answered) {
      body.push(h(`Lesson ${l.ordinal + 1}. ${l.content.title}`, HeadingLevel.HEADING_2));
      l.content.exercises.forEach((e, i) => body.push(p([new TextRun({ text: `Exercise ${i + 1}`, bold: true })]), ...md(e.solution)));
      if (l.content.quiz.length) {
        body.push(p([new TextRun({ text: "Quiz", bold: true })]));
        l.content.quiz.forEach((q, i) => body.push(...md(`${i + 1}. **${String.fromCharCode(97 + q.answer)})** ${q.why}`)));
      }
    }
  }
  const doc = new Document({
    creator: "Learning AI",
    title: c.title,
    description: `${LEVEL_NAMES[c.level] ?? c.level} course on ${c.topic}`,
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    numbering: { config: [{ reference: "numbers", levels: [0, 1, 2, 3, 4, 5].map((level) => ({ level, format: LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 360 * (level + 1), hanging: 260 } } } })) }] },
    sections: [{ properties: {}, children: body }],
  });
  return Buffer.from(await Packer.toBuffer(doc));
}

export function fileNameFor(title: string, ext: string) {
  const base = title.replace(/[^\p{L}\p{N} ._-]+/gu, "").replace(/\s+/g, " ").trim().slice(0, 80) || "course";
  return `${base}.${ext}`;
}

/** Every written lesson of a course, in order, as an ExportCourse. */
export function exportable(id: string): ExportCourse {
  const d = getDb();
  const c = d.prepare("select * from course where id = ?").get(id) as Record<string, string | null> | undefined;
  const outline = json<CourseOutline>(c?.outline);
  if (!c || !outline) throw new HttpError(404, "Course not found, or its outline isn't ready.");
  const moduleOf = outline.modules.flatMap((m, mi) => m.lessons.map(() => mi));
  const rows = d.prepare("select ordinal, content, sources, videos from lesson where course_id = ? and current = 1 and status = 'ready' order by ordinal").all(id) as { ordinal: number; content: string; sources: string | null; videos: string | null }[];
  if (!rows.length) throw new HttpError(409, "No lesson is written yet.");
  return {
    title: c.title!,
    topic: c.topic!,
    level: c.level!,
    description: c.description ?? null,
    outline,
    facts: json<CourseFacts>(c.facts),
    exportedAt: new Date().toISOString(),
    lessons: rows.map((r) => ({ ordinal: r.ordinal, module: moduleOf[r.ordinal] ?? 0, content: json<LessonContent>(r.content)!, sources: json<LessonSources>(r.sources), videos: json<LessonVideo[]>(r.videos) ?? [] })),
  };
}
