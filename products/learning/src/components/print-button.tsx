"use client";

import { Printer } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** Opens the print dialog once the page (and its maths) has drawn; choose "Save as PDF" there. */
export function PrintOnLoad() {
  useEffect(() => {
    const t = setTimeout(() => window.print(), 800);
    return () => clearTimeout(t);
  }, []);
  return (
    <div data-print-hide className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-bg/95 px-6 py-3 text-[13px] backdrop-blur">
      <span className="text-fg-muted">Print view: choose &ldquo;Save as PDF&rdquo; in the print dialog.</span>
      <Button size="sm" variant="primary" onClick={() => window.print()}>
        <Printer className="size-3.5" /> Print or save as PDF
      </Button>
    </div>
  );
}
