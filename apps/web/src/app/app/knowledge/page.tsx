import { redirect } from "next/navigation";

/** Knowledge is part of Documents now: old links open the same tab there. */
export default async function KnowledgeRedirect({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const project = (await searchParams).project;
  redirect(`/app/documents?tab=ask${typeof project === "string" ? `&project=${encodeURIComponent(project)}` : ""}`);
}
