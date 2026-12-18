"use client";

import { redirect } from "next/navigation";
import { Suspense } from "react";
import { WorkHome } from "@/components/work/work-home";
import { COMPUTER_AI_HIDDEN } from "@/lib/work";

/** Computer AI: the same page as Work AI's, for tasks on this computer's screen (docs/23-computer-ai.md). Dropped for now: to Work AI. */
export default function ComputerAiPage() {
  if (COMPUTER_AI_HIDDEN) redirect("/app/work");
  return (
    <Suspense>
      <WorkHome engine="computer" />
    </Suspense>
  );
}
