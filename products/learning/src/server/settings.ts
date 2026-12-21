/**
 * Settings: your model server, your web search provider and your YouTube access. API keys are encrypted at rest with
 * AES-256-GCM under a key made on first run (data/secret.key, readable only by you), and never sent back to the
 * browser: the page sees only whether a key is set and its last four characters.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { ModelConfig } from "@/engine/gateway";
import { WEB_PROVIDERS, type WebProvider } from "@/engine/schemas";
import type { VideoSource } from "@/engine/videos";
import type { WebSearchDeps } from "@/engine/web-search";
import { DATA_DIR, getDb } from "./db";

/* ───────────── Encryption ───────────── */

function secretKey(): Buffer {
  const g = globalThis as { __learningKey?: Buffer };
  if (g.__learningKey) return g.__learningKey;
  getDb(); // makes the data folder
  const file = join(/*turbopackIgnore: true*/ DATA_DIR, "secret.key");
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString("base64"), { mode: 0o600 });
  const key = Buffer.from(readFileSync(file, "utf8").trim(), "base64");
  if (key.length !== 32) throw new Error(`${file} isn't a valid key. Delete it to make a new one (your saved API keys will then need to be entered again).`);
  g.__learningKey = key;
  return key;
}

/** "v1:" + base64(iv | tag | ciphertext). */
export function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", secretKey(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
}

export function open(sealed: string): string {
  const raw = Buffer.from(sealed.replace(/^v1:/, ""), "base64");
  const d = createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
}

/* ───────────── What is stored ───────────── */

interface Stored {
  model: { baseUrl: string; apiKey: string | null; model: string; fastModel: string };
  web: { provider: WebProvider | null; url: string; apiKey: string | null };
  videos: { source: VideoSource; apiKey: string | null; ytDlpPath: string };
}

const DEFAULTS: Stored = {
  model: { baseUrl: "https://api.openai.com/v1", apiKey: null, model: "", fastModel: "" },
  web: { provider: null, url: "", apiKey: null },
  videos: { source: "auto", apiKey: null, ytDlpPath: "" },
};

function stored(): Stored {
  const row = getDb().prepare("select value from setting where key = 'settings'").get() as { value: string } | undefined;
  if (!row) return structuredClone(DEFAULTS);
  const s = JSON.parse(row.value) as Partial<Stored>;
  return { model: { ...DEFAULTS.model, ...s.model }, web: { ...DEFAULTS.web, ...s.web }, videos: { ...DEFAULTS.videos, ...s.videos } };
}

function save(s: Stored) {
  getDb().prepare("insert into setting (key, value) values ('settings', ?) on conflict (key) do update set value = excluded.value").run(JSON.stringify(s));
}

const reveal = (sealed: string | null) => (sealed ? open(sealed) : "");

/* ───────────── What the page sees ───────────── */

export interface KeyInfo {
  set: boolean;
  /** The last four characters, so you can tell which key it is. */
  last4: string | null;
}
const keyInfo = (sealed: string | null): KeyInfo => {
  if (!sealed) return { set: false, last4: null };
  const k = open(sealed);
  return { set: true, last4: k.length > 8 ? k.slice(-4) : null };
};

export interface PublicSettings {
  model: { baseUrl: string; model: string; fastModel: string; apiKey: KeyInfo };
  web: { provider: WebProvider | null; url: string; apiKey: KeyInfo };
  videos: { source: VideoSource; ytDlpPath: string; apiKey: KeyInfo };
  /** Ready to write courses: a model is set up. */
  ready: boolean;
}

export function publicSettings(): PublicSettings {
  const s = stored();
  return {
    model: { baseUrl: s.model.baseUrl, model: s.model.model, fastModel: s.model.fastModel, apiKey: keyInfo(s.model.apiKey) },
    web: { provider: s.web.provider, url: s.web.url, apiKey: keyInfo(s.web.apiKey) },
    videos: { source: s.videos.source, ytDlpPath: s.videos.ytDlpPath, apiKey: keyInfo(s.videos.apiKey) },
    ready: !!s.model.baseUrl && !!s.model.model,
  };
}

/* ───────────── Changing them ───────────── */

/** A key field: a new key, null to remove the saved one, or left out to keep it. */
const keyField = z.string().trim().max(4000).nullable().optional();
const url = z.string().trim().max(500).refine((v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v), "Use an http:// or https:// address");

export const settingsUpdateSchema = z.object({
  model: z.object({ baseUrl: url.optional(), model: z.string().trim().max(200).optional(), fastModel: z.string().trim().max(200).optional(), apiKey: keyField }).optional(),
  web: z.object({ provider: z.enum(WEB_PROVIDERS).nullable().optional(), url: url.optional(), apiKey: keyField }).optional(),
  videos: z.object({ source: z.enum(["auto", "api", "ytdlp", "off"]).optional(), ytDlpPath: z.string().trim().max(500).optional(), apiKey: keyField }).optional(),
});
export type SettingsUpdate = z.infer<typeof settingsUpdateSchema>;

const nextKey = (cur: string | null, v: string | null | undefined) => (v === undefined ? cur : v === null || v === "" ? null : seal(v));

export function updateSettings(u: SettingsUpdate): PublicSettings {
  const s = stored();
  if (u.model) {
    const { apiKey, ...rest } = u.model;
    s.model = { ...s.model, ...strip(rest), apiKey: nextKey(s.model.apiKey, apiKey) };
  }
  if (u.web) {
    const { apiKey, ...rest } = u.web;
    s.web = { ...s.web, ...strip(rest), apiKey: nextKey(s.web.apiKey, apiKey) };
  }
  if (u.videos) {
    const { apiKey, ...rest } = u.videos;
    s.videos = { ...s.videos, ...strip(rest), apiKey: nextKey(s.videos.apiKey, apiKey) };
  }
  save(s);
  return publicSettings();
}

const strip = <T extends Record<string, unknown>>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/* ───────────── For the engine ───────────── */

/** The model that writes the course: the outline, the key facts, the lessons, the latest developments. */
export function modelConfig(): ModelConfig {
  const s = stored();
  return { baseUrl: s.model.baseUrl, apiKey: reveal(s.model.apiKey), model: s.model.model };
}

/** The model for small jobs (search queries, the video pick): the cheaper one when one is set, else the main one. */
export function fastModelConfig(): ModelConfig {
  const s = stored();
  return { baseUrl: s.model.baseUrl, apiKey: reveal(s.model.apiKey), model: s.model.fastModel || s.model.model };
}

export function webDeps(): WebSearchDeps {
  const s = stored();
  return { provider: s.web.provider, url: s.web.url || null, key: s.web.apiKey ? reveal(s.web.apiKey) : null };
}

export function videoSettings(): { source: VideoSource; key: string | null; ytDlpPath: string } {
  const s = stored();
  return { source: s.videos.source, key: s.videos.apiKey ? reveal(s.videos.apiKey) : null, ytDlpPath: s.videos.ytDlpPath };
}
