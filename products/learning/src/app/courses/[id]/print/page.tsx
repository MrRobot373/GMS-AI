/**
 * A whole course on paper: every written lesson in order, each on a new page, maths rendered, solutions and the quiz
 * key at the end. The browser's "Save as PDF" turns it into the PDF export.
 */
import { Equation, MathMarkdown } from "@/components/math-markdown";
import { PrintOnLoad } from "@/components/print-button";
import { exportable } from "@/server/export";

export const dynamic = "force-dynamic";

const LEVEL_NAMES: Record<string, string> = { basic: "Basic", intermediate: "Intermediate", advanced: "Advanced", full: "Beginner to advanced" };

function H({ children }: { children: React.ReactNode }) {
  return <h3 className="mt-6 mb-2 text-[15px] font-semibold text-fg">{children}</h3>;
}

export default async function PrintCourse({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let c;
  try {
    c = exportable(id);
  } catch (e) {
    return <p className="p-10 text-[14px] text-fg-muted">{e instanceof Error ? e.message : "This course can't be printed yet."}</p>;
  }
  let n = 0;
  return (
    <div className="h-full overflow-y-auto bg-bg print:overflow-visible">
      <PrintOnLoad />
      <article className="mx-auto max-w-3xl px-8 py-10 text-[13.5px] leading-relaxed text-fg">
        <header>
          <h1 className="font-serif text-[34px] leading-tight tracking-[-0.02em]">{c.title}</h1>
          <p className="mt-1 text-[13px] text-fg-subtle">
            {LEVEL_NAMES[c.level] ?? c.level} course on {c.topic}. Written by Learning AI; printed {c.exportedAt.slice(0, 10)}.
          </p>
          {c.description && <p className="mt-4">{c.description}</p>}
          <h2 className="mt-8 mb-2 text-[17px] font-semibold">Contents</h2>
          <ol className="space-y-1.5">
            {c.outline.modules.map((m, mi) => (
              <li key={mi}>
                <span className="font-medium">
                  {mi + 1}. {m.title}
                </span>
                <ol className="mt-0.5 pl-5 text-fg-muted">
                  {m.lessons.map((l) => (
                    <li key={l.title}>
                      {++n}. {l.title}
                    </li>
                  ))}
                </ol>
              </li>
            ))}
          </ol>
        </header>

        {c.lessons.map((l) => {
          const x = l.content;
          return (
            <section key={l.ordinal} className="print-lesson mt-14">
              <h2 className="font-serif text-[26px] leading-tight">
                Lesson {l.ordinal + 1}. {x.title}
              </h2>
              <div className="print-avoid mt-3 rounded-lg border border-border p-3">
                <div className="mb-1 font-medium">You&apos;ll be able to</div>
                <ul className="list-disc pl-5 text-fg-muted">
                  {x.objectives.map((o, i) => (
                    <li key={i}>{o}</li>
                  ))}
                </ul>
              </div>
              <H>Theory</H>
              <MathMarkdown content={x.theory} />
              <H>Explanation</H>
              <MathMarkdown content={x.explanation} />
              {x.equations.length > 0 && <H>Equations and units</H>}
              {x.equations.map((e, i) => (
                <div key={i} className="print-avoid mb-3 rounded-lg border border-border p-3">
                  <div className="mb-1 font-medium">{e.name}</div>
                  <Equation latex={e.latex} expression={e.expression} />
                  {e.symbols.length > 0 && (
                    <table className="mt-2 w-full text-[12.5px]">
                      <tbody>
                        {e.symbols.map((s, j) => (
                          <tr key={j} className="border-t border-border">
                            <td className="py-0.5 pr-3 font-mono">{s.symbol}</td>
                            <td className="py-0.5 pr-3 text-fg-muted">{s.meaning}</td>
                            <td className="py-0.5 font-mono text-fg-muted">{s.unit || "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                  <p className="mt-2 text-[12.5px] text-warning">
                    <span className="font-medium">Applies when:</span> {e.validity}
                  </p>
                </div>
              ))}
              <H>Worked example</H>
              <MathMarkdown content={x.workedExample.problem} />
              {x.workedExample.given.length > 0 && (
                <ul className="mt-2 list-disc pl-5 text-fg-muted">
                  {x.workedExample.given.map((g, i) => (
                    <li key={i}>
                      <MathMarkdown content={g} className="inline" />
                    </li>
                  ))}
                </ul>
              )}
              <ol className="mt-2 list-decimal space-y-1 pl-5">
                {x.workedExample.steps.map((s, i) => (
                  <li key={i}>
                    <MathMarkdown content={s} />
                  </li>
                ))}
              </ol>
              <p className="mt-2 rounded-md bg-success-soft px-3 py-2 text-success">
                <span className="font-medium">Answer:</span> <MathMarkdown content={x.workedExample.answer} className="inline" />
              </p>
              {x.exercises.length > 0 && <H>Practice exercises</H>}
              {x.exercises.map((e, i) => (
                <div key={i} className="print-avoid mb-2">
                  <span className="font-medium">Exercise {i + 1}. </span>
                  <MathMarkdown content={e.problem} />
                  {e.hint && <p className="text-[12.5px] text-fg-subtle italic">Hint: {e.hint}</p>}
                </div>
              ))}
              {x.diagrams.length > 0 && <H>Diagrams to look at</H>}
              <ul className="space-y-1">
                {x.diagrams.map((d, i) => (
                  <li key={i}>
                    <span className="font-medium">{d.title}:</span> {d.description} <span className="text-fg-subtle italic">Find it in: {d.reference}</span>
                  </li>
                ))}
              </ul>
              <H>Common mistakes</H>
              <ul className="list-disc space-y-1 pl-5">
                {x.commonMistakes.map((m, i) => (
                  <li key={i}>
                    <MathMarkdown content={m} />
                  </li>
                ))}
              </ul>
              <H>Takeaways</H>
              <ul className="list-disc space-y-1 pl-5">
                {x.takeaways.map((k, i) => (
                  <li key={i}>
                    <MathMarkdown content={k} />
                  </li>
                ))}
              </ul>
              {x.quiz.length > 0 && <H>Quiz</H>}
              <ol className="list-decimal space-y-2 pl-5">
                {x.quiz.map((q, i) => (
                  <li key={i} className="print-avoid">
                    <MathMarkdown content={q.question} />
                    <ol className="mt-0.5 list-[lower-alpha] pl-5 text-fg-muted">
                      {q.options.map((o, j) => (
                        <li key={j}>
                          <MathMarkdown content={o} className="inline" />
                        </li>
                      ))}
                    </ol>
                  </li>
                ))}
              </ol>
              {x.references.length > 0 && <H>References</H>}
              <ul className="list-disc pl-5 text-fg-muted">
                {x.references.map((r, i) => (
                  <li key={i}>
                    {r.title}
                    {r.author ? `, ${r.author}` : ""} ({r.kind})
                  </li>
                ))}
              </ul>
              {!!l.sources?.sources.length && <H>Sources this lesson was written from</H>}
              <ol className="list-decimal pl-5 text-[12.5px] text-fg-muted">
                {l.sources?.sources.map((s) => (
                  <li key={s.n}>
                    {s.title} <span className="text-fg-subtle">({s.url})</span>
                  </li>
                ))}
              </ol>
            </section>
          );
        })}

        <section className="print-lesson mt-14">
          <h2 className="font-serif text-[26px]">Solutions and quiz answers</h2>
          {c.lessons.map((l) => (
            <div key={l.ordinal} className="mt-6">
              <h3 className="text-[15px] font-semibold">
                Lesson {l.ordinal + 1}. {l.content.title}
              </h3>
              {l.content.exercises.map((e, i) => (
                <div key={i} className="mt-2">
                  <span className="font-medium">Exercise {i + 1}. </span>
                  <MathMarkdown content={e.solution} />
                </div>
              ))}
              {l.content.quiz.length > 0 && (
                <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px]">
                  {l.content.quiz.map((q, i) => (
                    <li key={i}>
                      <span className="font-medium">{String.fromCharCode(97 + q.answer)})</span> <MathMarkdown content={q.why} className="inline" />
                    </li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </section>
      </article>
    </div>
  );
}
