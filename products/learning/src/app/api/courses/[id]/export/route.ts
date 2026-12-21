import { courseToDocx, courseToMarkdown, exportable, fileNameFor } from "@/server/export";
import { HttpError, route } from "@/server/http";

const disposition = (name: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

export const GET = route<{ id: string }>(async (req, { id }) => {
  const format = new URL(req.url).searchParams.get("format") ?? "docx";
  const c = exportable(id);
  if (format === "md") return new Response(courseToMarkdown(c), { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": disposition(fileNameFor(c.title, "md")) } });
  if (format === "docx")
    return new Response(new Uint8Array(await courseToDocx(c)), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "content-disposition": disposition(fileNameFor(c.title, "docx")) } });
  throw new HttpError(400, "Export as docx or md; for PDF, use the print view.");
});
