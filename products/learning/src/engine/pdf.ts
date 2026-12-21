/** The text of a PDF's first pages, for web pages that are PDFs (datasheets, application notes, standards' drafts). */

function normalize(text: string): string {
  return text
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export interface PdfRead {
  text: string;
  pagesRead: number;
  numPages: number;
}

export async function pdfRead(data: Buffer, opts: { maxChars: number; maxPages?: number; signal?: AbortSignal }): Promise<PdfRead> {
  const { getDocumentProxy } = await import("unpdf");
  // Errors only: a broken file's warnings would just fill the log.
  const pdf = await getDocumentProxy(new Uint8Array(data), { verbosity: 0 });
  try {
    const parts: string[] = [];
    let n = 0;
    let p = 1;
    for (; p <= Math.min(pdf.numPages, opts.maxPages ?? 30) && n < opts.maxChars; p++) {
      opts.signal?.throwIfAborted();
      const { items } = await (await pdf.getPage(p)).getTextContent();
      const text = normalize(items.map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : "")).join(""));
      if (text) parts.push(text), (n += text.length + 2);
    }
    return { text: parts.join("\n\n"), pagesRead: p - 1, numPages: pdf.numPages };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
