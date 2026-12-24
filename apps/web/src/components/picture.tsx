"use client";

/** Pictures from the web in lessons and answers: the app's own copies, what to notice in them, and where they're from. */
import type { PictureLayout } from "@aatmiq/shared";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useState } from "react";
import { webHref } from "@/components/chat/citations";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/overlay";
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

/** The pictures found for one place in an answer. */
export interface PictureGroup {
  mark: string;
  layout: PictureLayout;
  items: ShownImage[];
}

const srcOf = (i: ShownImage) => `/api/images/${encodeURIComponent(i.id)}`;

/** Who made it, the page it's from and its licence. */
function Credit({ image: i }: { image: ShownImage }) {
  const t = useT();
  const page = webHref(i.pageUrl);
  const licence = webHref(i.licenceUrl ?? undefined);
  const link = "underline decoration-border-strong underline-offset-2 hover:text-fg";
  return (
    <p className="mt-1 text-[11.5px] break-words text-fg-subtle">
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
  );
}

/** Pictures at full size, one at a time (arrow keys go through them). */
function Enlarged({ images, at, onAt, onRemove }: { images: ShownImage[]; at: number | null; onAt: (n: number | null) => void; onRemove?: (id: string) => void }) {
  const t = useT();
  const i = at === null ? null : images[at];
  const go = (by: number) => at !== null && onAt((at + by + images.length) % images.length);
  const many = images.length;
  // On the page, not the picture: the dialog opens with its close button focused.
  useEffect(() => {
    if (at === null || many < 2) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      onAt((at + (e.key === "ArrowLeft" ? -1 : 1) + many) % many);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [at, many, onAt]);
  if (!i) return null;
  return (
    <Dialog open onOpenChange={(open) => !open && onAt(null)} title={images.length > 1 ? t("Picture {n} of {total}", { n: at! + 1, total: images.length }) : t("Picture")} className="max-w-5xl">
      <div>
        {/* eslint-disable-next-line @next/next/no-img-element -- the app's own copy, served by the API to signed-in people */}
        <img key={i.id} src={srcOf(i)} alt={i.alt} width={i.width} height={i.height} className="mx-auto h-auto max-h-[70dvh] w-auto max-w-full rounded-lg bg-white object-contain" />
        <div className="mt-3 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[13.5px] leading-relaxed text-fg">{i.caption}</p>
            <Credit image={i} />
            {onRemove && (
              <Button
                variant="ghost"
                size="sm"
                className="mt-1 -ml-2 text-fg-subtle"
                onClick={() => {
                  onAt(null);
                  onRemove(i.id);
                }}
              >
                <X className="size-3.5" /> {t("Remove this picture")}
              </Button>
            )}
          </div>
          {images.length > 1 && (
            <div className="flex shrink-0 gap-1">
              <Button variant="outline" size="icon-sm" onClick={() => go(-1)} aria-label={t("Previous picture")}>
                <ChevronLeft className="size-4" />
              </Button>
              <Button variant="outline" size="icon-sm" onClick={() => go(1)} aria-label={t("Next picture")}>
                <ChevronRight className="size-4" />
              </Button>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/** A picture that opens at full size. `cover` fills its box (a gallery's tiles); otherwise all of it shows. */
function Thumb({ image: i, onOpen, onBroken, cover, className }: { image: ShownImage; onOpen: () => void; onBroken: () => void; cover?: boolean; className?: string }) {
  const t = useT();
  return (
    <button type="button" onClick={onOpen} title={t("Enlarge")} aria-label={t("Enlarge: {picture}", { picture: i.alt })} className={cn("block w-full cursor-zoom-in overflow-hidden bg-white focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent", className)}>
      {/* Its size is known, so the text doesn't jump when it loads. */}
      {/* eslint-disable-next-line @next/next/no-img-element -- the app's own copy, served by the API to signed-in people */}
      <img src={srcOf(i)} alt="" width={i.width} height={i.height} loading="lazy" onError={onBroken} className={cover ? "size-full object-cover" : "mx-auto h-auto max-h-[440px] w-auto max-w-full object-contain"} />
    </button>
  );
}

const CARD = "overflow-hidden rounded-xl border border-border bg-surface";

/** One picture with its caption and credit. */
export function Picture({ image: i, onRemove, small, className }: { image: ShownImage; onRemove?: () => void; small?: boolean; className?: string }) {
  const t = useT();
  const [broken, setBroken] = useState(false);
  const [at, setAt] = useState<number | null>(null);
  if (broken) return null;
  return (
    <figure className={cn("group/picture", CARD, !small && "my-5", className)} data-testid="picture">
      <div className="relative">
        <Thumb image={i} onOpen={() => setAt(0)} onBroken={() => setBroken(true)} />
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
      <figcaption className={cn("border-t border-border", small ? "px-3 py-2" : "px-4 py-2.5")}>
        <p className={cn("leading-relaxed text-fg-muted", small ? "text-[12.5px]" : "text-[13px]")}>{i.caption}</p>
        <Credit image={i} />
      </figcaption>
      <Enlarged images={[i]} at={at} onAt={setAt} />
    </figure>
  );
}

/** Up to four of one subject: the first large, the others beside it. Captions are in the enlarged view, sources below. */
function Gallery({ images, onRemove }: { images: ShownImage[]; onRemove?: (id: string) => void }) {
  const t = useT();
  const [at, setAt] = useState<number | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const shown = images.filter((i) => !broken.includes(i.id)).slice(0, 4);
  if (!shown.length) return null;
  if (shown.length === 1) return <Picture image={shown[0]!} onRemove={onRemove && (() => onRemove(shown[0]!.id))} />;
  const n = shown.length;
  const sites = shown.filter((i, k) => shown.findIndex((x) => x.site === i.site) === k);
  return (
    <figure className="my-5" data-testid="picture-gallery">
      <div className={cn("grid gap-1.5 overflow-hidden rounded-xl", n === 2 ? "h-52 grid-cols-2 sm:h-64" : "h-72 grid-cols-2 sm:h-80 sm:grid-cols-3", n === 3 ? "grid-rows-2" : n === 4 && "grid-rows-[3fr_2fr] sm:grid-rows-2")}>
        {shown.map((i, k) => (
          <Thumb
            key={i.id}
            image={i}
            cover
            onOpen={() => setAt(k)}
            onBroken={() => setBroken((b) => [...b, i.id])}
            className={cn(
              "h-full min-h-0",
              n === 3 && k === 0 && "col-span-2 sm:row-span-2",
              // Four: one large, a wide one above two small ones on a phone; on a wider page two columns of it.
              n === 4 && (k === 0 ? "col-span-2 sm:col-span-1 sm:row-span-2" : k === 1 ? "hidden sm:block sm:col-span-2" : ""),
            )}
          />
        ))}
      </div>
      <figcaption className="mt-1.5 text-[11.5px] text-fg-subtle">
        {t("Pictures:")}{" "}
        {sites.map((i, k) => (
          <span key={i.id}>
            {k > 0 && " · "}
            <a href={webHref(i.pageUrl)} target="_blank" rel="noopener noreferrer" className="underline decoration-border-strong underline-offset-2 hover:text-fg">
              {i.site}
            </a>
          </span>
        ))}
      </figcaption>
      <Enlarged images={shown} at={at} onAt={setAt} onRemove={onRemove} />
    </figure>
  );
}

/** Where a picture beside the text stands: under it on a phone, floating from there up. */
const SIDE = "my-4 sm:float-left sm:clear-both sm:mt-1 sm:mr-5 sm:mb-3 sm:w-64";

/** Around text with pictures beside it: headings, tables and code start below them; lists keep their bullets clear. */
export const BESIDE_PICTURES = "flow-root [&_h1]:clear-both [&_h2]:clear-both [&_h3]:clear-both [&_ol]:flow-root [&_pre]:clear-both [&_table]:clear-both [&_ul]:flow-root";

export function PictureGroupView({ group: { layout, items }, onRemove }: { group: Pick<PictureGroup, "layout" | "items">; onRemove?: (id: string) => void }) {
  const removing = (i: ShownImage) => onRemove && (() => onRemove(i.id));
  if (!items.length) return null;
  if (layout === "gallery") return <Gallery images={items} onRemove={onRemove} />;
  if (layout === "compare" && items.length > 1)
    return (
      <div className={cn("my-5 grid gap-3", items.length === 2 ? "sm:grid-cols-2" : "sm:grid-cols-3")} data-testid="picture-compare">
        {items.map((i) => (
          <Picture key={i.id} image={i} onRemove={removing(i)} small className="flex flex-col [&>div]:flex [&>div]:flex-1 [&>div]:items-center [&>div]:bg-surface-2" />
        ))}
      </div>
    );
  return <Picture image={items[0]!} onRemove={removing(items[0]!)} small={layout === "side"} className={layout === "side" ? SIDE : undefined} />;
}

/** While pictures are looked for: a quiet box about the size they'll have. */
export function PicturePlaceholder({ layout }: { layout: PictureLayout }) {
  const t = useT();
  return (
    <div role="status" className={cn("grid animate-pulse place-items-center rounded-xl border border-border bg-surface-2 text-[12px] text-fg-subtle", layout === "side" ? cn(SIDE, "h-40") : "my-5 h-56")} data-testid="picture-loading">
      {t("Looking for a picture…")}
    </div>
  );
}
