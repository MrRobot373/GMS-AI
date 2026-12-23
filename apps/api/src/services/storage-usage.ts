/**
 * Storage limits (docs/24-storage.md): how much each person, each project and the organization keeps, and the check
 * an upload passes first.
 *
 * - A person's space: their Documents (files not in a project), their chats' folders (Python in chat) and their Work AI
 *   tasks outside projects.
 * - A project's space: its sources (uploaded, pasted, saved from a task) and its Work AI tasks.
 * - The organization: all of it.
 *
 * Documents count by the size of the file kept (every version until it's deleted), read from the database, so they are
 * always current. Folders (a chat's, a task's) count by what's on disk; walking them can take minutes (a task's folder
 * can hold a whole software project), so they are measured in the background, every half hour and again after an
 * upload into one, and a request uses the last measurement. A project's own server folder (Working in a folder) is the
 * organization's disk and isn't counted. Over a limit, uploads and new Work AI tasks are refused; nothing already kept
 * is deleted.
 */
import { and, chat, document, eq, inArray, isNull, organization, project, sql, user, workTask, type DB } from "@aatmiq/db";
import { DEFAULT_STORAGE_SETTINGS, type StorageSettings, type StorageUse } from "@aatmiq/shared";
import { join } from "node:path";
import type { AppContext } from "../context";
import { HttpError } from "../errors";
import { fill, msg } from "../i18n";
import { folderBytes } from "./work-storage";

const MB = 1024 * 1024;
const SWEEP_MS = 30 * 60_000;
/** The last measurement of each chat's and task's folder (bytes). */
const folders = new Map<string, number>();
let sweeping: Promise<void> | null = null;
let sweptAt = 0;
/** Ended tasks' folders don't change: when each was measured, as the task's last change (measured again only when it differs). */
const settled = new Map<string, number>();

/** A folder's size as last measured (0 before its first measurement). Starts a measurement when one is due. */
function folder(ctx: AppContext, dir: string): number {
  sweepIfDue(ctx);
  return folders.get(dir) ?? 0;
}

export function sweepIfDue(ctx: AppContext) {
  if (sweeping || Date.now() - sweptAt < SWEEP_MS) return;
  sweeping = sweep(ctx)
    .catch((e) => console.error("storage: measuring folders failed", e instanceof Error ? e.message : e))
    .finally(() => {
      sweptAt = Date.now();
      sweeping = null;
    });
}

/** Measure every chat's and task's folder, one after another (in the background). */
async function sweep(ctx: AppContext) {
  const [chats, tasks] = await Promise.all([
    ctx.db.select({ id: chat.id }).from(chat),
    ctx.db.select({ id: workTask.id, finishedAt: workTask.finishedAt, updatedAt: workTask.updatedAt }).from(workTask),
  ]);
  const seen = new Set<string>();
  for (const c of chats) {
    const dir = chatDir(ctx, c.id);
    seen.add(dir);
    folders.set(dir, await folderBytes(dir));
  }
  for (const t of tasks) {
    const dir = ctx.work.taskDir(t.id);
    seen.add(dir);
    const change = t.finishedAt && !ctx.work.isLive(t.id) ? t.updatedAt.getTime() : null;
    if (change !== null && settled.get(dir) === change && folders.has(dir)) continue;
    folders.set(dir, await folderBytes(dir));
    if (change === null) settled.delete(dir);
    else settled.set(dir, change);
  }
  for (const dir of folders.keys()) if (!seen.has(dir)) forgetFolder(dir);
}

/** Measure one folder again soon (a file was added to a chat's or a task's folder). */
export function remeasure(_ctx: AppContext, dir: string): Promise<void> {
  return folderBytes(dir).then((bytes) => void folders.set(dir, bytes));
}
/** A deleted task's or chat's folder no longer counts. */
export const forgetFolder = (dir: string) => {
  settled.delete(dir);
  return folders.delete(dir);
};
/** When the folders were last measured (null: not yet since the server started). */
export const foldersMeasuredAt = () => (sweptAt ? new Date(sweptAt).toISOString() : null);
/** For tests: measure now. */
export async function measureNow(ctx: AppContext) {
  settled.clear();
  await sweep(ctx);
  sweptAt = Date.now();
}

export async function getStorageSettings(db: DB): Promise<StorageSettings> {
  const [org] = await db.select({ s: organization.storageSettings }).from(organization).limit(1);
  return { ...DEFAULT_STORAGE_SETTINGS, ...(org?.s ?? {}) };
}

const toBytes = (mb: number | null | undefined) => (mb === null || mb === undefined ? null : mb * MB);

const chatDir = (ctx: AppContext, chatId: string) => join(ctx.chatSandbox.root, chatId);

async function docBytes(db: DB, where: ReturnType<typeof and>): Promise<number> {
  const [r] = await db.select({ n: sql<string>`coalesce(sum(${document.sizeBytes}), 0)` }).from(document).where(where);
  return Number(r?.n ?? 0);
}

function taskBytes(ctx: AppContext, ids: string[]): number {
  let n = 0;
  for (const id of ids) n += folder(ctx, ctx.work.taskDir(id));
  return n;
}

/** A person's own space: their files outside projects. */
export async function personUse(ctx: AppContext, userId: string): Promise<StorageUse> {
  const { db } = ctx;
  const [settings, [row]] = await Promise.all([getStorageSettings(db), db.select({ limitMb: user.storageLimitMb }).from(user).where(eq(user.id, userId))]);
  const documents = await docBytes(db, and(eq(document.ownerId, userId), isNull(document.projectId)));
  const chats = await db.select({ id: chat.id }).from(chat).where(eq(chat.userId, userId));
  let chatBytes = 0;
  for (const c of chats) chatBytes += folder(ctx, chatDir(ctx, c.id));
  const tasks = await db.select({ id: workTask.id }).from(workTask).where(and(eq(workTask.userId, userId), isNull(workTask.projectId)));
  const work = taskBytes(
    ctx,
    tasks.map((t) => t.id),
  );
  return { usedBytes: documents + chatBytes + work, limitBytes: toBytes(row?.limitMb ?? settings.personMb), parts: { documents, chats: chatBytes, work } };
}

/** A project's space: its sources and its Work AI tasks. */
export async function projectUse(ctx: AppContext, projectId: string): Promise<StorageUse> {
  const { db } = ctx;
  const [settings, [row]] = await Promise.all([getStorageSettings(db), db.select({ limitMb: project.storageLimitMb }).from(project).where(eq(project.id, projectId))]);
  const documents = await docBytes(db, and(eq(document.projectId, projectId)));
  const tasks = await db.select({ id: workTask.id }).from(workTask).where(eq(workTask.projectId, projectId));
  const work = taskBytes(
    ctx,
    tasks.map((t) => t.id),
  );
  return { usedBytes: documents + work, limitBytes: toBytes(row?.limitMb ?? settings.projectMb), parts: { documents, chats: 0, work } };
}

/** Everything the organization keeps. */
export async function orgUse(ctx: AppContext): Promise<StorageUse> {
  const { db } = ctx;
  const settings = await getStorageSettings(db);
  const documents = await docBytes(db, undefined);
  const chatRows = await db.select({ id: chat.id }).from(chat);
  let chats = 0;
  for (const c of chatRows) chats += folder(ctx, chatDir(ctx, c.id));
  const tasks = await db.select({ id: workTask.id }).from(workTask);
  const work = taskBytes(
    ctx,
    tasks.map((t) => t.id),
  );
  return { usedBytes: documents + chats + work, limitBytes: toBytes(settings.orgMb), parts: { documents, chats, work } };
}

/** "1.9 GB", "350 MB", "12 KB". */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * MB) return `${Math.round((bytes / (1024 * MB)) * 10) / 10} GB`;
  if (bytes >= MB) return `${Math.round((bytes / MB) * 10) / 10} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

const full = (text: string, use: StorageUse) => new HttpError(413, fill(text, { used: formatSize(use.usedBytes), limit: formatSize(use.limitBytes ?? 0) }), "storage_full");
const over = (use: StorageUse, adding: number) => use.limitBytes !== null && use.usedBytes + adding > use.limitBytes;

/**
 * Throws a 413 ("storage_full") when `adding` bytes would take the project (when given) or else the person, or the
 * organization, past its limit. `adding` 1 asks whether anything more fits (a new Work AI task).
 */
export async function ensureSpace(ctx: AppContext, who: { userId: string; projectId?: string | null }, adding: number): Promise<void> {
  if (who.projectId) {
    const p = await projectUse(ctx, who.projectId);
    if (over(p, adding)) throw full(msg("This project's space is full: {used} of {limit} used. Delete files in the project, or ask your admin for more space."), p);
  } else {
    const u = await personUse(ctx, who.userId);
    if (over(u, adding)) throw full(msg("Your space is full: {used} of {limit} used. Delete files you no longer need, or ask your admin for more space."), u);
  }
  const settings = await getStorageSettings(ctx.db);
  if (settings.orgMb !== null) {
    const o = await orgUse(ctx);
    if (over(o, adding)) throw full(msg("Your organization's storage is full: {used} of {limit} used. Ask your admin to free space or raise the limit."), o);
  }
}

/** One space that is filling up, for the alerts: whose it is and how full. */
export interface Filling {
  /** "user:<id>", "project:<id>" or "org". */
  key: string;
  name: string;
  /** Who to tell besides the admins: the person, or the project's owner. */
  ownerId: string | null;
  projectId: string | null;
  use: StorageUse;
  /** Used share of the limit (1: full). */
  share: number;
}

/**
 * Spaces at or over `from` of their limit, fullest first; null while the folders haven't been measured yet (after a
 * start), since a task's folder would count as empty. The database is asked once per kind, not once per person.
 */
export async function fillingSpaces(ctx: AppContext, from: number): Promise<Filling[] | null> {
  sweepIfDue(ctx);
  if (!sweptAt) return null;
  const { db } = ctx;
  const [settings, people, projects, docs, chats, tasks] = await Promise.all([
    getStorageSettings(db),
    db.select({ id: user.id, name: user.name, limitMb: user.storageLimitMb }).from(user).where(eq(user.status, "active")),
    db.select({ id: project.id, name: project.name, ownerId: project.ownerId, limitMb: project.storageLimitMb }).from(project),
    db
      .select({ ownerId: document.ownerId, projectId: document.projectId, n: sql<string>`coalesce(sum(${document.sizeBytes}), 0)` })
      .from(document)
      .groupBy(document.ownerId, document.projectId),
    db.select({ id: chat.id, userId: chat.userId }).from(chat),
    db.select({ id: workTask.id, userId: workTask.userId, projectId: workTask.projectId }).from(workTask),
  ]);
  const uses = new Map<string, StorageUse["parts"]>();
  const add = (key: string, part: keyof StorageUse["parts"], n: number) => {
    const p = uses.get(key) ?? { documents: 0, chats: 0, work: 0 };
    p[part] += n;
    uses.set(key, p);
  };
  const both = (key: string, part: keyof StorageUse["parts"], n: number) => {
    add(key, part, n);
    add("org", part, n);
  };
  for (const r of docs) both(r.projectId ? `project:${r.projectId}` : `user:${r.ownerId}`, "documents", Number(r.n));
  for (const c of chats) both(`user:${c.userId}`, "chats", folder(ctx, chatDir(ctx, c.id)));
  for (const t of tasks) both(t.projectId ? `project:${t.projectId}` : `user:${t.userId}`, "work", folder(ctx, ctx.work.taskDir(t.id)));
  const found: Filling[] = [];
  const check = (key: string, name: string, limitMb: number | null, ownerId: string | null, projectId: string | null) => {
    const parts = uses.get(key);
    const limitBytes = toBytes(limitMb);
    if (!parts || !limitBytes) return;
    const usedBytes = parts.documents + parts.chats + parts.work;
    const share = usedBytes / limitBytes;
    if (share >= from) found.push({ key, name, ownerId, projectId, use: { usedBytes, limitBytes, parts }, share });
  };
  for (const p of people) check(`user:${p.id}`, p.name, p.limitMb ?? settings.personMb, p.id, null);
  for (const p of projects) check(`project:${p.id}`, p.name, p.limitMb ?? settings.projectMb, p.ownerId, p.id);
  check("org", "", settings.orgMb, null, null);
  return found.sort((a, b) => b.share - a.share);
}

/** For Admin → Storage: the organization, who and which projects use the most, and the largest files. */
export async function storageOverview(ctx: AppContext) {
  const { db } = ctx;
  const settings = await getStorageSettings(db);
  const org = await orgUse(ctx);
  const people = await db.select({ id: user.id, name: user.name, email: user.email, limitMb: user.storageLimitMb }).from(user).where(eq(user.status, "active"));
  const projects = await db.select({ id: project.id, name: project.name, limitMb: project.storageLimitMb }).from(project);
  const peopleUse = await Promise.all(people.map(async (p) => ({ ...p, ...(await personUse(ctx, p.id)) })));
  const projectsUse = await Promise.all(projects.map(async (p) => ({ ...p, ...(await projectUse(ctx, p.id)) })));
  const largest = await db
    .select({ id: document.id, name: document.name, sizeBytes: document.sizeBytes, ownerId: document.ownerId, projectId: document.projectId, createdAt: document.createdAt })
    .from(document)
    .orderBy(sql`${document.sizeBytes} desc`)
    .limit(20);
  const names = new Map(people.map((p) => [p.id, p.name]));
  const projectNames = new Map(projects.map((p) => [p.id, p.name]));
  const owners = largest.map((d) => d.ownerId).filter((id): id is string => !!id && !names.has(id));
  if (owners.length) for (const o of await db.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, owners))) names.set(o.id, o.name);
  const byUse = <T extends StorageUse>(a: T, b: T) => b.usedBytes - a.usedBytes;
  return {
    settings,
    foldersMeasuredAt: foldersMeasuredAt(),
    org,
    people: peopleUse.sort(byUse).slice(0, 50),
    projects: projectsUse.sort(byUse).slice(0, 50),
    largest: largest.map((d) => ({ ...d, ownerName: d.ownerId ? (names.get(d.ownerId) ?? null) : null, projectName: d.projectId ? (projectNames.get(d.projectId) ?? null) : null })),
  };
}
