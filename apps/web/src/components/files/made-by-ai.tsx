"use client";

import { useQuery } from "@tanstack/react-query";
import { Download, MessageSquare, Workflow } from "lucide-react";
import Link from "next/link";
import { useSession } from "@/components/app/session";
import { FileIcon } from "@/components/documents/use-documents";
import { formatSize } from "@/components/storage/storage-bar";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/spinner";
import { useT } from "@/i18n";
import { get } from "@/lib/api";
import { timeAgo } from "@/lib/format";

/** A file the AI made: in a Work AI task's folder, or by Python in a chat (apps/api/src/routes/work.ts, /api/files/ai). */
interface AiFile {
  source: "task" | "chat";
  /** The task's or the chat's id. */
  id: string;
  title: string;
  projectId: string | null;
  path: string;
  size: number;
  modifiedAt: string;
}

const enc = encodeURIComponent;
const downloadUrl = (f: AiFile) => (f.source === "task" ? `/api/work/tasks/${f.id}/files/content?path=${enc(f.path)}&download=1` : `/api/chats/${f.id}/files/content?path=${enc(f.path)}&download=1`);
const openUrl = (f: AiFile) => (f.source === "task" ? `/app/work/${f.id}` : f.projectId ? `/app/projects/${f.projectId}/${f.id}` : `/app/chat/${f.id}`);

/** The Files page's "Made by AI": the latest files Work AI tasks and chats made for this person, newest first. */
export function MadeByAi({ q }: { q: string }) {
  const t = useT();
  const { workspaceId } = useSession();
  const files = useQuery({ queryKey: ["files-ai", workspaceId], queryFn: () => get<{ items: AiFile[]; work: boolean }>(`/api/files/ai?workspaceId=${workspaceId}`), enabled: !!workspaceId });
  const needle = q.trim().toLowerCase();
  const rows = (files.data?.items ?? []).filter((f) => !needle || f.path.toLowerCase().includes(needle) || f.title.toLowerCase().includes(needle));

  return (
    <div className="mt-4 overflow-hidden rounded-xl border border-border bg-surface" data-testid="made-by-ai">
      {files.isLoading ? (
        <div className="space-y-3 p-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-9" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <div className="px-6 py-14 text-center text-[13.5px] text-fg-muted">
          {needle ? t("No files match") : t("Nothing yet. Files that Work AI tasks and Python in chat make for you show up here.")}
        </div>
      ) : (
        rows.map((f) => {
          const name = f.path.split("/").pop() ?? f.path;
          return (
            <div key={`${f.source}/${f.id}/${f.path}`} className="flex items-center gap-3 border-b border-border px-4 py-3 last:border-0 hover:bg-surface-2/40">
              <FileIcon name={name} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13.5px] text-fg" title={f.path}>
                  {name}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] text-fg-subtle">
                  <span>{formatSize(f.size)}</span>
                  <span className="inline-flex min-w-0 items-center gap-1">
                    · {f.source === "task" ? <Workflow className="size-3" /> : <MessageSquare className="size-3" />}
                    <Link href={openUrl(f)} className="max-w-72 truncate hover:text-fg hover:underline">
                      {f.title}
                    </Link>
                  </span>
                  <span>· {timeAgo(f.modifiedAt, t)}</span>
                </div>
              </div>
              <Button size="sm" variant="ghost" onClick={() => (window.location.href = downloadUrl(f))} aria-label={t("Download {name}", { name })}>
                <Download className="size-3.5" /> <span className="max-sm:hidden">{t("Download")}</span>
              </Button>
            </div>
          );
        })
      )}
    </div>
  );
}
