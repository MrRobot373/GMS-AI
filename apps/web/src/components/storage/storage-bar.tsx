"use client";

import { useQuery } from "@tanstack/react-query";
import { HardDrive } from "lucide-react";
import { useT } from "@/i18n";
import { get } from "@/lib/api";
import { cn } from "@/lib/cn";

/** Space used and allowed (apps/api/src/services/storage-usage.ts); limitBytes null: no limit. */
export interface StorageUse {
  usedBytes: number;
  limitBytes: number | null;
  parts: { documents: number; chats: number; work: number };
}

/** "1.9 GB", "350 MB", "12 KB". */
export function formatSize(bytes: number): string {
  const mb = 1024 * 1024;
  if (bytes >= 1024 * mb) return `${Math.round((bytes / (1024 * mb)) * 10) / 10} GB`;
  if (bytes >= mb) return `${Math.round((bytes / mb) * 10) / 10} MB`;
  if (bytes <= 0) return "0 MB";
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** Shown amber from 80% and red when full (uploads are refused then). */
export const WARN_AT = 0.8;

export const useStorage = (path: string | null) => useQuery({ queryKey: ["storage", path], queryFn: () => get<StorageUse>(path!), enabled: !!path, staleTime: 30_000 });

/** How much of a space is used, as a line of text and a bar: the person's own (`/api/storage`) or a project's. */
export function StorageBar({ path, label, className }: { path: string; label: string; className?: string }) {
  const q = useStorage(path);
  if (!q.data) return null;
  return <StorageMeter use={q.data} label={label} className={className} />;
}

export function StorageMeter({ use, label, className }: { use: StorageUse; label: string; className?: string }) {
  const t = useT();
  const { usedBytes: used, limitBytes: limit } = use;
  const share = limit ? Math.min(1, used / limit) : 0;
  const state = !limit ? "none" : used >= limit ? "full" : share >= WARN_AT ? "warn" : "ok";
  return (
    <div className={cn("rounded-xl border border-border bg-surface px-4 py-3", className)} data-testid="storage-bar">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px]">
        <HardDrive className="size-3.5 text-fg-subtle" />
        <span className="text-fg">{label}</span>
        <span className="text-fg-muted tabular-nums">
          {limit ? t("{used} of {limit} used", { used: formatSize(used), limit: formatSize(limit) }) : t("{used} used · no limit", { used: formatSize(used) })}
        </span>
        {state === "warn" && <span className="text-warning">{t("Almost full")}</span>}
        {state === "full" && <span className="text-danger">{t("Full: new uploads are refused until files are deleted")}</span>}
      </div>
      {limit ? (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label={label}>
          <div className={cn("h-full rounded-full", state === "full" ? "bg-danger" : state === "warn" ? "bg-warning" : "bg-accent")} style={{ width: `${Math.max(share * 100, used > 0 ? 1 : 0)}%` }} />
        </div>
      ) : null}
    </div>
  );
}
