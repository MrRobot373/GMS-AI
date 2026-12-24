"use client";

/** A picture from the web in a lesson or an answer: the app's own copy, what to notice in it, and where it's from. */
import { X } from "lucide-react";
import { useState } from "react";
import { webHref } from "@/components/chat/citations";
import { useT } from "@/i18n";
import { cn } from "@/lib/cn";

export interface ShownImage {
  id: string;
  width: number;
  height: number;
  alt: string;
  caption: string;
  pageUrl: string;
  site: string;
  credit?: string | null;
  licence?: string | null;
  licenceUrl?: string | null;
  checked: "seen" | "described";
}

export function Picture({ image: i, onRemove, className }: { image: ShownImage; onRemove?: () => void; className?: string }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  if (broken) return null;
  const src = `/api/images/${encodeURIComponent(i.id)}`;
  const page = webHref(i.pageUrl);
  const licence = webHref(i.licenceUrl ?? undefined);
  const link = "underline decoration-border-strong underline-offset-2 hover:text-fg";
  return (
    <figure className={cn("group/picture my-5 overflow-hidden rounded-xl border border-border bg-surface", className)} data-testid="picture">
      <div className="relative bg-white">
        <a href={src} target="_blank" rel="noopener noreferrer" title={t("Open the picture")} className="block">
          {/* Its size is known, so the text doesn't jump when it loads. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- the app's own copy, served by the API to signed-in people */}
          <img src={src} alt={i.alt} width={i.width} height={i.height} loading="lazy" onError={() => setBroken(true)} className="mx-auto h-auto max-h-[440px] w-auto max-w-full object-contain" />
        </a>
        {onRemove && (
          <button
            type="button"
            onClick={onRemove}
            aria-label={t("Remove this picture")}
            title={t("Remove this picture")}
            className="absolute top-2 right-2 grid size-7 place-items-center rounded-md border border-border bg-surface text-fg-muted opacity-0 transition-opacity group-hover/picture:opacity-100 hover:text-fg focus-visible:opacity-100 [@media(hover:none)]:opacity-100 print:hidden"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>
      <figcaption className="border-t border-border px-4 py-2.5">
        <p className="text-[13px] leading-relaxed text-fg-muted">{i.caption}</p>
        <p className="mt-1 text-[11.5px] text-fg-subtle">
          {i.credit ? `${i.credit} · ` : ""}
          {page ? (
            <a href={page} target="_blank" rel="noopener noreferrer" className={link}>
              {i.site}
            </a>
          ) : (
            i.site
          )}
          {i.licence && (
            <>
              {" · "}
              {licence ? (
                <a href={licence} target="_blank" rel="noopener noreferrer" className={link}>
                  {i.licence}
                </a>
              ) : (
                i.licence
              )}
            </>
          )}
          {i.checked === "described" && ` · ${t("chosen by its description")}`}
        </p>
      </figcaption>
    </figure>
  );
}
