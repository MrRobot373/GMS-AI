/**
 * Text extraction and chunking for uploaded documents. Everything runs locally.
 */

import { fill, msg } from "../i18n";

export interface PageText {
  page: number | null;
  text: string;
}

export interface Chunk {
  ordinal: number;
  page: number | null;
  content: string;
}

export class UnsupportedFileError extends Error {}
/** A picture, with OCR turned off: there's no text to take from it, but a model that reads images can still look at it. */
export class OcrOffError extends UnsupportedFileError {}

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "tif", "tiff", "bmp"]);

/** A picture file (by its name), which chat can show to a model that reads images. */
export function isPictureName(name: string): boolean {
  return IMAGE_EXTENSIONS.has(extensionOf(name));
}
const SHEET_EXTENSIONS = new Set(["xlsx", "xlsm"]);
/** Pages with less text than this are treated as scanned and read with OCR. */
const SCANNED_PAGE_CHARS = 25;
/**
 * Scanned pages read with OCR per PDF (DOC_MAX_OCR_PAGES; default: all of them, up to the page limit). It was 60, which
 * left a scanned textbook 95% unsearchable (11 Dec: three 600-800 page scanned books). It runs in the background job.
 */
const maxOcrPages = () => Number(process.env.DOC_MAX_OCR_PAGES) || Number(process.env.DOC_MAX_PDF_PAGES) || 2_000;
const MAX_SHEET_ROWS = 20_000;

const TEXT_EXTENSIONS = new Set([
  "txt", "md", "markdown", "csv", "tsv", "json", "yaml", "yml", "xml", "html", "htm", "log", "ini", "toml",
  "js", "jsx", "ts", "tsx", "py", "java", "go", "rs", "rb", "php", "c", "h", "cpp", "hpp", "cs", "kt", "swift",
  "sql", "sh", "css", "scss", "vue", "svelte",
]);

export const SUPPORTED_HINT = "PDF, Word (.docx), Excel (.xlsx), images, text, Markdown, CSV and code files";

export function extensionOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i >= 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function isSupported(name: string): boolean {
  const ext = extensionOf(name);
  return ext === "pdf" || ext === "docx" || TEXT_EXTENSIONS.has(ext) || SHEET_EXTENSIONS.has(ext) || IMAGE_EXTENSIONS.has(ext);
}

function stripHtml(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function cellText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as { result?: unknown; text?: string; richText?: { text: string }[]; hyperlink?: string; error?: string };
    if (o.richText) return o.richText.map((r) => r.text).join("");
    if (o.result !== undefined) return cellText(o.result);
    if (o.text !== undefined) return String(o.text);
    if (o.error) return o.error;
    return "";
  }
  return String(v).replace(/\s+/g, " ").trim();
}

/** Each sheet becomes one "page": a header line with the sheet name, then one line per row, cells separated by " | ". */
async function extractSheets(data: Buffer): Promise<PageText[]> {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(data as unknown as ArrayBuffer);
  const pages: PageText[] = [];
  wb.eachSheet((ws, i) => {
    const lines: string[] = [];
    let rows = 0;
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (rows++ >= MAX_SHEET_ROWS) return;
      const cells = (row.values as unknown[]).slice(1).map(cellText);
      while (cells.length && !cells[cells.length - 1]) cells.pop();
      if (cells.some(Boolean)) lines.push(cells.join(" | "));
    });
    // Blank lines every 25 rows let the chunker split big sheets on row boundaries.
    const body = lines.map((l, n) => (n > 0 && n % 25 === 0 ? `\n${l}` : l)).join("\n");
    pages.push({ page: i, text: `Sheet: ${ws.name}\n\n${body}` });
  });
  return pages;
}

/** A PDF opened for reading; one that needs a password or is damaged will never open, so retrying can't help. */
async function openPdf(data: Buffer, opts: { verbosity?: number } = {}) {
  const { getDocumentProxy } = await import("unpdf");
  try {
    return await getDocumentProxy(new Uint8Array(data), opts);
  } catch (e) {
    const name = (e as { name?: string })?.name;
    if (name === "PasswordException") throw new UnsupportedFileError(msg("This PDF is password-protected. Remove the password and upload it again."));
    if (name === "InvalidPDFException") throw new UnsupportedFileError(msg("This PDF is damaged and can't be read."));
    throw e;
  }
}

async function extractPdf(data: Buffer): Promise<PageText[]> {
  const { extractText: pdfText, renderPageAsImage } = await import("unpdf");
  const pdf = await openPdf(data);
  const { maxPdfPages } = await import("./file-check");
  if (pdf.numPages > maxPdfPages()) {
    await pdf.loadingTask.destroy();
    throw new UnsupportedFileError(fill(msg("This PDF has {pages} pages; documents can have up to {max}. Split it into parts."), { pages: pdf.numPages, max: maxPdfPages() }));
  }
  const { text } = await pdfText(pdf, { mergePages: false });
  const pages = (text as string[]).map((t, i) => ({ page: i + 1, text: t }));
  const { ocrEnabled, ocrImage } = await import("./ocr");
  if (!ocrEnabled()) return pages;
  const scanned = pages.filter((p) => p.text.replace(/\s/g, "").length < SCANNED_PAGE_CHARS).slice(0, maxOcrPages());
  if (!scanned.length) return pages;
  // Scanned pages are drawn with the full pdf.js, which decodes JBIG2 and JPEG 2000 images; unpdf's build can't (its
  // image decoders are left out), so a scanned book drew as a blank page with a few coloured boxes and OCR read
  // nothing (11 Dec: three textbooks of JBIG2 scans, about 140 characters a page). unpdf stays the fallback.
  const full = await openFullPdf(data).catch(() => null);
  try {
    for (const p of scanned) {
      const png = full ? await renderFull(full, p.page) : Buffer.from(await renderPageAsImage(pdf, p.page, { canvasImport: () => import("@napi-rs/canvas"), scale: 2 }));
      p.text = await ocrImage(png);
    }
  } finally {
    await full?.loadingTask.destroy().catch(() => {});
  }
  return pages;
}

type FullPdf = Awaited<ReturnType<(typeof import("pdfjs-dist/legacy/build/pdf.mjs"))["getDocument"]>["promise"]>;

/** The PDF opened with the full pdf.js and its image decoders (pdfjs-dist's wasm folder). */
async function openFullPdf(data: Buffer): Promise<FullPdf> {
  const { createRequire } = await import("node:module");
  const { dirname, join } = await import("node:path");
  const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  // In Node, pdf.js runs its "worker" in the same thread and takes it from globalThis.pdfjsWorker when one is set.
  // unpdf sets its own there (the one without image decoders), so the full pdf.js is handed its own worker while it
  // starts up (it keeps it from then on), and unpdf gets its own back.
  const prev = (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
  // @ts-expect-error: the worker module ships without type declarations.
  const { WorkerMessageHandler } = (await import("pdfjs-dist/legacy/build/pdf.worker.mjs")) as { WorkerMessageHandler: unknown };
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = { WorkerMessageHandler };
  try {
    return await pdfjs.getDocument({
      data: new Uint8Array(data),
      // Image decoders, the 14 standard fonts and character maps, all from the package (nothing is downloaded).
      wasmUrl: join(root, "wasm") + "/",
      standardFontDataUrl: join(root, "standard_fonts") + "/",
      cMapUrl: join(root, "cmaps") + "/",
      verbosity: 0,
    }).promise;
  } finally {
    (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = prev;
  }
}

/** One page as a PNG at twice its size (about 150 dpi for a book page), enough for OCR. */
async function renderFull(pdf: FullPdf, pageNo: number): Promise<Buffer> {
  const page = await pdf.getPage(pageNo);
  const viewport = page.getViewport({ scale: 2 });
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvas: canvas as never, canvasContext: canvas.getContext("2d") as never, viewport }).promise;
  page.cleanup();
  return canvas.toBuffer("image/png");
}

/** What `pdfRead` read of a PDF. */
export interface PdfRead {
  text: string;
  /** Pages read (from the first), and how many the PDF has: fewer read means it stopped early. */
  pagesRead: number;
  numPages: number;
}

/**
 * The text a PDF carries, from its first pages until there's `maxChars` of it or `maxPages` were
 * read, never with OCR: cheap enough for a page read from the web, where a scanned PDF just has no
 * text. Says how many pages were read, so a caller can tell the reader the rest wasn't. Each page
 * checks `signal` first; the document is let go either way.
 */
export async function pdfRead(data: Buffer, opts: { maxChars: number; maxPages?: number; signal?: AbortSignal }): Promise<PdfRead> {
  // Errors only: a broken file's warnings would just fill the log.
  const pdf = await openPdf(data, { verbosity: 0 });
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

/** The text of a PDF's first pages (see pdfRead). */
export async function pdfText(data: Buffer, opts: { maxChars: number; maxPages?: number; signal?: AbortSignal }): Promise<string> {
  return (await pdfRead(data, opts)).text;
}

export async function extractText(name: string, data: Buffer): Promise<PageText[]> {
  const ext = extensionOf(name);
  const { fileProblem } = await import("./file-check");
  const problem = fileProblem(name, data);
  if (problem) throw new UnsupportedFileError(problem);
  if (ext === "pdf") return extractPdf(data);
  if (SHEET_EXTENSIONS.has(ext)) return extractSheets(data);
  if (IMAGE_EXTENSIONS.has(ext)) {
    const { ocrEnabled, ocrImage } = await import("./ocr");
    if (!ocrEnabled()) throw new OcrOffError("Reading text from images (OCR) is turned off on this server.");
    return [{ page: null, text: await ocrImage(data) }];
  }
  if (ext === "docx") {
    const mammoth = await import("mammoth");
    const { value } = await mammoth.extractRawText({ buffer: data });
    return [{ page: null, text: value }];
  }
  if (TEXT_EXTENSIONS.has(ext)) {
    const text = decodeText(data);
    return [{ page: null, text: ext === "html" || ext === "htm" ? stripHtml(text) : text }];
  }
  throw new UnsupportedFileError(`This file type isn't supported yet. Upload ${SUPPORTED_HINT}.`);
}

/**
 * A text file's characters. Windows saves "Unicode" text and Excel's "Unicode Text" as UTF-16,
 * which read as UTF-8 is every other byte a NUL; tell it by the byte-order mark, or without one by
 * the zero bytes in every other position.
 */
export function decodeText(data: Buffer): string {
  // UTF-16 comes in pairs of bytes; a stray last byte is dropped.
  const le = (b: Buffer) => b.subarray(0, b.length & ~1).toString("utf16le");
  const be = (b: Buffer) => Buffer.from(b.subarray(0, b.length & ~1)).swap16().toString("utf16le");
  if (data[0] === 0xef && data[1] === 0xbb && data[2] === 0xbf) return data.subarray(3).toString("utf8");
  if (data[0] === 0xff && data[1] === 0xfe) return le(data.subarray(2));
  if (data[0] === 0xfe && data[1] === 0xff) return be(data.subarray(2));
  const pairs = Math.min(data.length, 4000) >> 1;
  if (pairs >= 2) {
    let even = 0;
    let odd = 0;
    for (let i = 0; i < pairs; i++) {
      if (data[2 * i] === 0) even++;
      if (data[2 * i + 1] === 0) odd++;
    }
    if (odd > pairs * 0.4 && even < pairs * 0.05) return le(data);
    if (even > pairs * 0.4 && odd < pairs * 0.05) return be(data);
  }
  return data.toString("utf8");
}

function normalize(text: string): string {
  return text
    // Postgres text can't hold NUL, and other control characters only get in the way of search.
    .replace(/[\u0000-\u0008\u000e-\u001f\u007f]/g, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Split long text on sentence boundaries, falling back to hard cuts. */
function splitLong(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  let cur = "";
  for (const s of sentences) {
    if (s.length > max) {
      if (cur) out.push(cur), (cur = "");
      for (let i = 0; i < s.length; i += max) out.push(s.slice(i, i + max));
      continue;
    }
    if ((cur + s).length > max && cur) out.push(cur), (cur = "");
    cur += s;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * Paragraph-aware chunks of ~`size` characters with ~`overlap` characters carried over,
 * so an answer that spans a boundary is still found. Each chunk keeps its starting page.
 */
export function chunkPages(pages: PageText[], size = 1200, overlap = 200): Chunk[] {
  const chunks: Chunk[] = [];
  let cur = "";
  let carried = 0; // length of `cur` that is overlap copied from the previous chunk
  let curPage: number | null = null;

  const flush = () => {
    const content = cur.trim();
    if (content) chunks.push({ ordinal: chunks.length, page: curPage, content });
    const tail = content.slice(-overlap);
    const cut = tail.indexOf(" ");
    cur = content.length > overlap && cut >= 0 ? tail.slice(cut + 1) + "\n" : "";
    carried = cur.length;
  };

  for (const p of pages) {
    // Each page starts its own chunk, so a passage is cited with the page it's on: a short PDF isn't all "page 1", and
    // no text from one page is carried over under the next page's number.
    if (p.page !== null && cur.trim()) {
      if (cur.length > carried) chunks.push({ ordinal: chunks.length, page: curPage, content: cur.trim() });
      cur = "";
      carried = 0;
    }
    const paras = normalize(p.text).split(/\n\n+/);
    for (const para of paras) {
      for (const piece of splitLong(para, size)) {
        if (cur.length === carried) curPage = p.page;
        if (cur.length + piece.length > size && cur.trim()) {
          flush();
          curPage = p.page;
        }
        cur += (cur && !cur.endsWith("\n") ? "\n\n" : "") + piece;
      }
    }
  }
  // Emit the remainder only if it has new text beyond the carried-over overlap.
  if (cur.length > carried && cur.trim()) chunks.push({ ordinal: chunks.length, page: curPage, content: cur.trim() });
  return chunks;
}
