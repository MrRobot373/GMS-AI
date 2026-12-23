import { z } from "zod";

/**
 * Storage limits (docs/24-storage.md): how much each person, each project and the whole organization may keep.
 * Sizes are in MB; null means no limit. An admin can give one person or one project its own limit.
 */
export const DEFAULT_STORAGE_SETTINGS = {
  /** A person's own files: Documents, chat files, Work AI tasks outside projects. */
  personMb: 2048 as number | null,
  /** A project's files: its sources and its Work AI tasks. */
  projectMb: 5120 as number | null,
  /** Everything together. */
  orgMb: null as number | null,
};
export type StorageSettings = typeof DEFAULT_STORAGE_SETTINGS;

const mb = z.number().int().min(10).max(100_000_000).nullable();
export const storageSettingsSchema = z.object({ personMb: mb.optional(), projectMb: mb.optional(), orgMb: mb.optional() });
/** One person's or one project's own limit; null goes back to the default. */
export const storageLimitSchema = z.object({ limitMb: mb });

/** Space used and allowed, in bytes (limit null: no limit). Shown as a bar from `warnAt` (80%) on. */
export interface StorageUse {
  usedBytes: number;
  limitBytes: number | null;
  /** What makes up the total. */
  parts: { documents: number; chats: number; work: number };
}
export const STORAGE_WARN_AT = 0.8;
/** From here on the admins are told too (Admin → Health); the person is told from STORAGE_WARN_AT. */
export const STORAGE_ALERT_AT = 0.9;
