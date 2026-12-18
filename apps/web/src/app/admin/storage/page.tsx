"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Section, Table, Td } from "@/components/admin/table";
import { PageHeader } from "@/components/app/page-header";
import { formatSize, StorageMeter, type StorageUse } from "@/components/storage/storage-bar";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Card } from "@/components/ui/misc";
import { Skeleton } from "@/components/ui/spinner";
import { useT } from "@/i18n";
import { get, put } from "@/lib/api";
import { timeAgo } from "@/lib/format";

/** MB; null: no limit (apps/api/src/services/storage-usage.ts). */
interface Settings {
  personMb: number | null;
  projectMb: number | null;
  orgMb: number | null;
}
interface Overview {
  settings: Settings;
  /** When chat and Work AI folders were last measured (in the background, every half hour); null: not yet. */
  foldersMeasuredAt: string | null;
  org: StorageUse;
  people: (StorageUse & { id: string; name: string; email: string; limitMb: number | null })[];
  projects: (StorageUse & { id: string; name: string; limitMb: number | null })[];
  largest: { id: string; name: string; sizeBytes: number; ownerName: string | null; projectName: string | null; createdAt: string }[];
}

/** GB as typed ("2", "0.5", "") to MB (null when empty); at least 10 MB. */
const toMb = (gb: string) => (gb.trim() === "" ? null : Math.max(10, Math.round(Number(gb) * 1024) || 10));
const toGb = (mb: number | null) => (mb === null ? "" : String(Math.round((mb / 1024) * 100) / 100));

export default function AdminStorage() {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["admin-storage"], queryFn: () => get<Overview>("/api/admin/storage") });
  const [form, setForm] = useState<{ personMb: string; projectMb: string; orgMb: string } | null>(null);
  useEffect(() => {
    if (q.data) setForm({ personMb: toGb(q.data.settings.personMb), projectMb: toGb(q.data.settings.projectMb), orgMb: toGb(q.data.settings.orgMb) });
  }, [q.data]);
  const refresh = () => qc.invalidateQueries({ queryKey: ["admin-storage"] });
  const save = useMutation({
    mutationFn: () => put("/api/admin/storage", { personMb: toMb(form!.personMb), projectMb: toMb(form!.projectMb), orgMb: toMb(form!.orgMb) }),
    onSuccess: () => {
      refresh();
      toast.success(t("Storage limits saved"));
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const setOwn = useMutation({
    mutationFn: ({ kind, id, limitMb }: { kind: "users" | "projects"; id: string; limitMb: number | null }) => put(`/api/admin/storage/${kind}/${id}`, { limitMb }),
    onSuccess: () => {
      refresh();
      toast.success(t("Limit saved"));
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!q.data || !form) return <Skeleton className="h-96 rounded-xl" />;
  const d = q.data;
  const dirty = toMb(form.personMb) !== d.settings.personMb || toMb(form.projectMb) !== d.settings.projectMb || toMb(form.orgMb) !== d.settings.orgMb;

  return (
    <div className="space-y-10">
      <PageHeader
        title={t("Storage")}
        description={t("How much each person and each project may keep. Over a limit, uploads and new Work AI tasks are refused with how much is used; nothing already kept is deleted.")}
        actions={
          <Button variant="primary" size="sm" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate()} data-testid="save-storage">
            {t("Save changes")}
          </Button>
        }
      />
      <div className="space-y-2">
        <StorageMeter use={d.org} label={t("The whole organization")} />
        <p className="text-[12px] text-fg-subtle">
          {d.foldersMeasuredAt
            ? t("Files are counted as they're added. Chat and Work AI folders were measured {when}; they're measured every half hour.", { when: timeAgo(d.foldersMeasuredAt, t) })
            : t("Files are counted as they're added. Chat and Work AI folders are being measured; until then they count as empty.")}
        </p>
      </div>

      <Section title={t("Limits")} description={t("In GB. Leave a box empty for no limit. A person's or a project's own limit, set below, takes the place of the default.")}>
        <Card className="grid gap-4 p-4 sm:grid-cols-3">
          <Field label={t("Each person")} hint={t("Their Documents, chat files and Work AI tasks outside projects.")}>
            <Input type="number" min={0.01} step="any" value={form.personMb} onChange={(e) => setForm({ ...form, personMb: e.target.value })} data-testid="storage-person" />
          </Field>
          <Field label={t("Each project")} hint={t("Its sources and its Work AI tasks.")}>
            <Input type="number" min={0.01} step="any" value={form.projectMb} onChange={(e) => setForm({ ...form, projectMb: e.target.value })} data-testid="storage-project" />
          </Field>
          <Field label={t("Whole organization")} hint={t("Everything together, for example your server's disk or your plan.")}>
            <Input type="number" min={0.01} step="any" value={form.orgMb} onChange={(e) => setForm({ ...form, orgMb: e.target.value })} data-testid="storage-org" />
          </Field>
        </Card>
      </Section>

      <Section title={t("People")} description={t("Who keeps the most. Files they add to a project count against the project.")}>
        <Table head={[t("Person"), t("Used"), t("Documents"), t("Chat files"), t("Work AI"), t("Own limit (GB)")]}>
          {d.people.map((p) => (
            <tr key={p.id}>
              <Td>
                <div className="text-fg">{p.name}</div>
                <div className="text-[12px] text-fg-subtle">{p.email}</div>
              </Td>
              <Td className="tabular-nums">{usedOf(p, t)}</Td>
              <Td className="tabular-nums text-fg-muted">{formatSize(p.parts.documents)}</Td>
              <Td className="tabular-nums text-fg-muted">{formatSize(p.parts.chats)}</Td>
              <Td className="tabular-nums text-fg-muted">{formatSize(p.parts.work)}</Td>
              <Td>
                <OwnLimit value={p.limitMb} onSave={(limitMb) => setOwn.mutate({ kind: "users", id: p.id, limitMb })} />
              </Td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title={t("Projects")}>
        <Table head={[t("Project"), t("Used"), t("Sources"), t("Work AI"), t("Own limit (GB)")]}>
          {d.projects.map((p) => (
            <tr key={p.id}>
              <Td className="text-fg">{p.name}</Td>
              <Td className="tabular-nums">{usedOf(p, t)}</Td>
              <Td className="tabular-nums text-fg-muted">{formatSize(p.parts.documents)}</Td>
              <Td className="tabular-nums text-fg-muted">{formatSize(p.parts.work)}</Td>
              <Td>
                <OwnLimit value={p.limitMb} onSave={(limitMb) => setOwn.mutate({ kind: "projects", id: p.id, limitMb })} />
              </Td>
            </tr>
          ))}
        </Table>
      </Section>

      <Section title={t("Largest files")} description={t("To free space, ask the owner to delete what's no longer needed.")}>
        <Table head={[t("File"), t("Size"), t("Owner"), t("Project"), t("Added")]}>
          {d.largest.map((f) => (
            <tr key={f.id}>
              <Td className="max-w-[320px] truncate text-fg">{f.name}</Td>
              <Td className="tabular-nums">{formatSize(f.sizeBytes)}</Td>
              <Td className="text-fg-muted">{f.ownerName ?? "—"}</Td>
              <Td className="text-fg-muted">{f.projectName ?? t("Documents")}</Td>
              <Td className="text-fg-muted">{timeAgo(f.createdAt, t)}</Td>
            </tr>
          ))}
        </Table>
      </Section>
    </div>
  );
}

function usedOf(u: StorageUse, t: ReturnType<typeof useT>) {
  if (!u.limitBytes) return formatSize(u.usedBytes);
  const full = u.usedBytes >= u.limitBytes;
  return (
    <span className={full ? "text-danger" : u.usedBytes >= u.limitBytes * 0.8 ? "text-warning" : undefined}>
      {t("{used} of {limit}", { used: formatSize(u.usedBytes), limit: formatSize(u.limitBytes) })}
    </span>
  );
}

/** A person's or a project's own limit in GB; empty goes back to the default. */
function OwnLimit({ value, onSave }: { value: number | null; onSave: (mb: number | null) => void }) {
  const t = useT();
  const [v, setV] = useState(toGb(value));
  useEffect(() => setV(toGb(value)), [value]);
  const changed = toMb(v) !== value;
  return (
    <div className="flex items-center gap-1.5">
      <Input type="number" min={0.01} step="any" value={v} placeholder={t("Default")} onChange={(e) => setV(e.target.value)} className="h-8 w-24" />
      {changed && (
        <Button size="sm" variant="ghost" onClick={() => onSave(toMb(v))}>
          {t("Save")}
        </Button>
      )}
    </div>
  );
}
