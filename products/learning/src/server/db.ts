/**
 * The database: one SQLite file (data/learning.db, or LEARNING_DATA_DIR), built into Node itself, so there is nothing
 * to install or run beside the app. JSON columns hold a course's outline, key facts and latest developments, and a
 * lesson's content, sources and videos; they are validated before they are written (engine/schemas.ts).
 *
 * Writes are synchronous and SQLite serializes them, so two requests can't both start a new version of one lesson
 * (see the `generating` check in server/runner.ts). WAL mode keeps reads fast while a lesson is being saved.
 */
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";

/** Node prints "SQLite is an experimental feature" once; that line says nothing a person can act on. */
function quietSqliteWarning() {
  const g = globalThis as { __learningWarn?: boolean };
  if (g.__learningWarn) return;
  g.__learningWarn = true;
  const emit = process.emitWarning.bind(process);
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite is an experimental feature/.test(text)) return;
    return (emit as (...a: unknown[]) => void)(warning, ...rest);
  }) as typeof process.emitWarning;
}

/** Node's built-in SQLite, loaded at run time (a bundler would otherwise try to resolve it, and can't). */
const sqlite = () => process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");

// Not part of the build: the ignore comment keeps the bundler from copying this folder (your courses and keys) into it.
export const DATA_DIR = resolve(/*turbopackIgnore: true*/ process.env.LEARNING_DATA_DIR ?? join(/*turbopackIgnore: true*/ process.cwd(), "data"));

const SCHEMA = `
create table if not exists setting (
  key text primary key,
  value text not null
);

create table if not exists course (
  id text primary key,
  topic text not null,
  level text not null,
  brief text,
  lesson_count integer,
  title text not null,
  description text,
  tags text not null default '[]',
  status text not null default 'generating',      -- generating | ready | failed
  error text,
  outline text,                                    -- CourseOutline
  facts text,                                      -- CourseFacts
  latest text,                                     -- CourseLatest
  model text,                                      -- the model that designed it
  last_lesson integer,
  last_opened_at text,
  archived_at text,
  created_at text not null,
  updated_at text not null
);

create table if not exists lesson (
  id text primary key,
  course_id text not null references course(id) on delete cascade,
  ordinal integer not null,
  version integer not null default 1,
  current integer not null default 1,
  title text not null,
  status text not null default 'pending',          -- pending | generating | ready | failed
  stage text,                                      -- researching | writing | videos, while generating
  error text,
  content text,                                    -- LessonContent
  sources text,                                    -- LessonSources
  videos text,                                     -- LessonVideo[]
  videos_note text,
  model text,
  input_tokens integer,
  output_tokens integer,
  seconds real,
  created_at text not null,
  updated_at text not null,
  unique (course_id, ordinal, version)
);
create index if not exists lesson_current on lesson (course_id, current, ordinal);

create table if not exists lesson_state (
  course_id text not null references course(id) on delete cascade,
  ordinal integer not null,
  completed_at text,
  bookmarked_at text,
  note text,
  quiz_best integer,
  quiz_total integer,
  updated_at text not null,
  primary key (course_id, ordinal)
);

create table if not exists video_rating (
  video_id text primary key,
  rating text,                                     -- up | ok | down
  reason text,
  hidden integer not null default 0,
  title text,
  channel text,
  updated_at text not null
);

create table if not exists video_cache (
  hash text primary key,
  query text not null,
  results text not null,
  fetched_at integer not null
);

create table if not exists usage (
  id integer primary key autoincrement,
  course_id text,
  kind text not null,                              -- outline | facts | lesson | queries | videos | latest
  model text,
  input_tokens integer not null,
  output_tokens integer not null,
  estimated integer not null default 0,
  seconds real,
  at text not null
);
create index if not exists usage_course on usage (course_id);
`;

let db: DatabaseSyncType | null = null;

/** The database, opened (and its tables made) on first use; one connection per server process. */
export function getDb(): DatabaseSyncType {
  const g = globalThis as { __learningDb?: DatabaseSyncType };
  if (g.__learningDb) return g.__learningDb;
  if (db) return db;
  quietSqliteWarning();
  mkdirSync(DATA_DIR, { recursive: true });
  const { DatabaseSync } = sqlite();
  db = new DatabaseSync(join(/*turbopackIgnore: true*/ DATA_DIR, "learning.db"));
  db.exec("pragma journal_mode = wal; pragma foreign_keys = on; pragma busy_timeout = 5000;");
  db.exec(SCHEMA);
  g.__learningDb = db;
  return db;
}

/** Use another database (tests: ":memory:"). */
export function openDbAt(path: string): DatabaseSyncType {
  quietSqliteWarning();
  const { DatabaseSync } = sqlite();
  const d = new DatabaseSync(path);
  d.exec("pragma foreign_keys = on;");
  d.exec(SCHEMA);
  (globalThis as { __learningDb?: DatabaseSyncType }).__learningDb = d;
  db = d;
  return d;
}

export const now = () => new Date().toISOString();
export const json = <T>(v: string | null | undefined): T | null => (v ? (JSON.parse(v) as T) : null);
export const toJson = (v: unknown) => (v === null || v === undefined ? null : JSON.stringify(v));
