"use client";

import { redirect } from "next/navigation";
import { Suspense } from "react";
import { WorkHome } from "@/components/work/work-home";
import { SUPER_AI_HIDDEN } from "@/lib/work";

/** Super AI: the same page as Work AI's, on the Claude Code engine (docs/20-super-ai.md). Dropped for now: to Work AI. */
export default function SuperAiPage() {
  if (SUPER_AI_HIDDEN) redirect("/app/work");
  return (
    <Suspense>
      <WorkHome engine="claude" />
    </Suspense>
  );
}
