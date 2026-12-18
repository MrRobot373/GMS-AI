import { redirect } from "next/navigation";

/** Knowledge is part of Documents and of project chats now: old links open the project's sources in Documents. */
export default async function KnowledgeRedirect({ searchParams }: { searchParams: Promise<{ [key: string]: string | string[] | undefined }> }) {
  const project = (await searchParams).project;
  redirect(`/app/documents?tab=projects${typeof project === "string" ? `&project=${encodeURIComponent(project)}` : ""}`);
}
