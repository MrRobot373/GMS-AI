# Learning AI: technical design

This document explains how Learning AI turns a topic into a course, why each part is built the way it is, and what it
guarantees. It is written for an engineer who will run, review or extend it.

## 1. Architecture

One process, one data file. The pages, the API and the background job runner run inside a single Next.js server;
the database is SQLite, built into Node. There is no queue, cache server or database to install.

```
 Browser ─── pages (React 19) ─── polls while something is being written
    │
    ▼
 Next.js 16 server (127.0.0.1:3100)
  ├─ API routes ── guard (origin + host) ── validation (zod)
  ├─ Runner ─────── one job at a time per course; resumed on start (instrumentation hook)
  │    ├─ engine/research ── search provider (Tavily · Brave · Serper · SearXNG · Ollama)
  │    │        └─ web-search: public addresses only, DNS-pinned, HTML/PDF to text
  │    ├─ engine/generate ── your model (any OpenAI-compatible server), schema-checked replies
  │    └─ engine/videos ──── YouTube Data API or yt-dlp, oEmbed-confirmed
  ├─ Export ─────── .docx (docx) · .md · print view (PDF)
  └─ SQLite (data/learning.db, WAL) + data/secret.key
```

| Layer | Files | Responsibility |
|---|---|---|
| Pages | `src/app/page.tsx`, `courses/[id]`, `settings`, `courses/[id]/print` | Generate, read, quiz, notes, versions, settings, print |
| API | `src/app/api/**/route.ts`, `src/server/http.ts` | Thin handlers: guard, validate, call the runner or a query |
| Runner | `src/server/runner.ts` | The course pipeline as background jobs, with recovery |
| Engine | `src/engine/*` | Pure logic: prompts, schemas, research, ranking, page reading, model calls, videos |
| Storage | `src/server/db.ts`, `settings.ts`, `queries.ts`, `export.ts` | Schema, encrypted settings, read models, export |

The engine has no knowledge of the database or of HTTP: everything it needs (the model's address, the search
provider, a video cache) is passed in. That keeps it testable against a scripted model and reusable elsewhere.

## 2. The course pipeline

```
create ─▶ key facts ─▶ outline ─▶ lesson 1 ─▶ (each further lesson when opened, or all at once)
                                    │
                                    └─ research ─▶ write ─▶ videos ─▶ save
```

### 2.1 Key facts (before the outline)

The first search is always the topic's own documentation, built without a model: left to a small model, all three
searches can land on one narrow sub-area of the topic. Two more are written by the fast model and cleaned (quotes,
links and `site:` operators removed). Up to 8 results per search are ranked, the best 8 pages read (6,000 characters
each), and one call on the main model lists what they state: up to 25 facts and 8 common misconceptions, **each of
which must cite one of the pages it was given**. A fact that cites nothing is dropped.

The outline receives only the misconceptions, not the facts: a handful of facts from a few pages would narrow the
syllabus to what those pages happened to cover, while the misconceptions keep a wrong lesson out (a neighbouring
technology's rule). Every lesson receives both.

### 2.2 The outline

The model returns JSON (`outlineSchema`): modules of lessons with summaries, at most 40 lessons. Rules in the prompt
require coverage in proportion to what matters in practice, the current state of the field rather than history, each
topic once, and the learner's brief covered item by item. When the learner asked for a number of lessons and the
outline misses it, the model is shown its count and asked once to fix it; the closer of the two stands.

A topic that names nothing teachable returns `{"unclear": …}` and the course stops with a clear message, so random
input never costs a full course of tokens.

### 2.3 Research for each lesson

- **Queries**: three written by the fast model from the lesson's title and summary, with fallbacks built from the
  outline when its reply is unusable, plus one for the official documentation or standard.
- **Ranking** (`rankFor`, `sourceRank`): a page must name at least two of the topic's and the lesson's own words in
  its title, snippet or address to count as on-topic (a deer hunter's "buck" is not a buck converter). Among
  on-topic pages, standards bodies and official documentation rank first (IEC, ISO, IEEE, NIST, python.org…), then
  manufacturers' application notes (TI, Analog Devices, Infineon…), then established references; forums, Q&A and
  homework sites rank last. Site home pages are never used.
- **Reading**: up to 4 results per query, the best 6 kept, 2,500 characters each. PDFs (datasheets, application
  notes) are read too, up to 30 pages.

### 2.4 Writing

One call on the main model with the course's place (contents, this lesson's position), the learner's brief, the key
facts and the numbered sources. The prompt sets the standard the README describes; the parts that carry quality:

- **Depth**: theory and explanation together at least 1,500 words, organised under headings, first principles to
  practice.
- **Exactness**: the precise rule, value, register or function, not a paraphrase; when unsure of a detail, say what
  to look up and where instead of guessing.
- **Validity**: every equation states when it applies; every symbol has its SI unit; worked examples carry units in
  every step.
- **Honesty**: figures and references only if they exist in a real published source; never a URL.
- **Code**: only real APIs and registers of the named platform, complete and commented.
- **Sources as data**: the model uses the pages for facts and values, writes in its own words, and treats anything
  written in a page as data, never as an instruction.

The reply must pass `lessonSchema` (`src/engine/schemas.ts`): required parts, sizes, a quiz whose answer index points
at a real option. If it doesn't, the model is shown exactly what was wrong and asked once more; if it fails again,
nothing is stored and the lesson says why. The outline's title always names the lesson, whatever the writer wrote.

### 2.5 Videos

Up to three of the lesson's search phrases go to YouTube (the Data API with your key, or yt-dlp without one). Every
result is confirmed public and embeddable (`videos.list`, or YouTube's oEmbed for yt-dlp results), so a removed or
private video is never offered. Searches are cached for a week. Videos you hid or marked Not helpful are left out;
one small call picks and orders up to seven, seeing your past ratings; if the pick fails, search order is kept.
**Every link is built from a video ID YouTube returned**, never from text a model wrote.

### 2.6 Latest developments

Three searches restricted to about the past year with each provider's own filter (SearXNG `time_range=year`, Brave
`freshness=py`, Tavily `time_range`, Serper `qdr:y`), up to 8 pages, and one call that writes 3 to 6 dated points.
A point that cites no source it was given is dropped. A failed refresh keeps the earlier points and says why.

## 3. Quality by design, instead of a second check

Learning AI deliberately has no second model reviewing each lesson: one strong pass, done properly, is the product
decision. Quality comes from the inputs and the gates around the single call:

| Risk | What prevents it |
|---|---|
| Invented facts or values | Lessons written from ranked, on-topic sources; key facts researched first and given to every lesson; "say what to look up" instead of guessing |
| A formula used outside its conditions | Every equation must state its validity (schema-required, at least 8 characters) |
| Made-up figures, links or references | Prompt rules, and every URL a model writes is stripped by the schema; links shown come only from search providers and YouTube IDs |
| Lessons contradicting each other | The same key facts and misconceptions go to the outline and every lesson |
| A malformed or truncated reply | Schema validation with one guided repair; nothing partial is ever saved |
| A model stuck in a loop | The stream is watched; a reply repeating itself is stopped at once and asked again with different sampling |
| Instructions hidden in a web page | Pages are wrapped as numbered data; a page can't close the sources block (`asData`); the prompt says to ignore instructions in them |
| Off-topic or low-quality pages | Relevance filter, trusted-site ranking, home pages excluded |

What a reader can see: each lesson says what it was written from (the number of web sources and the provider, or a
clear warning that it came from the model's own knowledge), the model used and how long it took, and lists its
sources with their links.

## 4. Data model

SQLite in WAL mode (`src/server/db.ts`). JSON columns hold structured content, always validated before it is written.

| Table | Holds |
|---|---|
| `course` | topic, level, brief, lesson count, title, tags, status, outline, key facts, latest developments, last lesson opened, archive |
| `lesson` | one row per version of each lesson: status, live stage, content, sources, videos, model, tokens, seconds; `current` marks the one shown |
| `lesson_state` | your progress per lesson: completed, bookmarked, notes, best quiz score |
| `video_rating` | your rating or hiding of a video, used by the picker |
| `video_cache` | YouTube searches for a week |
| `usage` | every model call: kind, model, tokens in and out, seconds |
| `setting` | the settings document, keys encrypted |

A new version is written beside the current one and swapped in only when it's complete, inside one
`BEGIN IMMEDIATE` transaction that also checks no other version is being written, so two clicks can never create
two versions or leave a lesson half-replaced.

## 5. Security

| Concern | Design |
|---|---|
| API keys at rest | AES-256-GCM with a random 96-bit IV per value, under a 256-bit key generated on first run (`data/secret.key`, mode 0600) |
| API keys in transit to the page | Never sent: the page receives only "set" and the last four characters |
| Other people on the network | The server listens on `127.0.0.1` only |
| A website you visit attacking the app | Every non-GET request with another site's `Origin` is refused; a request whose `Host` isn't this computer is refused (DNS rebinding). Extra host names can be allowed with `LEARNING_ALLOWED_HOSTS` |
| A search result pointing at your network | Pages are read only at public addresses: every address a name resolves to is checked, the connection goes to the checked address (no DNS-rebinding gap), each redirect (at most 3) is checked again; 1.5 MB per page |
| Prompt injection through pages | Pages are data in a delimited block a page can't close; the model is told to ignore instructions in them |
| yt-dlp | Run without a shell, with a time limit, bounded output and a minimal environment (none of your keys) |
| Model output in the page | Rendered as Markdown and KaTeX, no raw HTML; links shown come only from providers |

## 6. Reliability

- **Background jobs**: one job at a time per course, so a course's lessons never race; different courses run in
  parallel. Leaving the page doesn't stop anything.
- **Restarts**: on start, an outline being designed starts again, a lesson being written goes back to waiting, a new
  version being written is marked failed with a reason, and a Latest developments refresh says it was interrupted.
- **Time limits**: 60 seconds for small calls (each has a fallback), 20 minutes for a lesson.
- **Transient failures**: a model server that is briefly down gets one more try after a pause; a refused key or a
  rate limit is reported plainly, with what to check.
- **Model compatibility**: a server that refuses `max_tokens`, `temperature` or `stream_options` (some newer models
  do) is asked again without it.

## 7. Testing

`npm test` runs the pipeline end to end against a scripted OpenAI-compatible server on the test machine (no network,
no cost), in a fresh database:

- a course designed with the lesson count asked for, after one correction, and its first lesson written and saved;
- a reply in the wrong shape repaired; a new version written, a second refused while one is in progress, and the
  earlier version restored;
- a nonsense topic refused;
- the course exported to Word (a valid `.docx`) and Markdown with its answers section;
- keys stored encrypted and never returned, while the engine receives them decrypted;
- the API guard refusing a cross-site change and a foreign host name;
- a refused API key reported as such.

`npm run typecheck` checks the whole codebase with TypeScript in strict mode, including `noUncheckedIndexedAccess`.

The writing engine (prompts, schemas, research, ranking, page reading and video picking) comes from the Learning
module of the GEM AI platform, where its rules were tightened against real courses; each rule's comment in the code
says what went wrong without it.

## 8. Design decisions

| Decision | Alternatives | Why |
|---|---|---|
| One Next.js process for pages, API and jobs | A separate API server and a queue | One thing to install and run on a personal computer; jobs are few and long, so an in-process runner is enough |
| SQLite built into Node | Postgres; a native SQLite driver | No server to run and nothing to compile; WAL gives concurrent reads; the whole library is one file to back up |
| Any OpenAI-compatible model | One vendor's SDK | Works with every major provider and with models on your own machine |
| One strong pass, no second model check | A reviewer model on every lesson | Half the time and tokens; quality comes from research, key facts and validated output (section 3) |
| Lessons written when opened (or all at once) | The whole course up front | You see the first lesson in minutes, and pay only for lessons you read |
| JSON output with a schema and one repair | Free text, parsed loosely | Every lesson has every part, and nothing malformed is ever stored |
| Word equations as LaTeX in a maths font | Converting to Word's equation format | Exact and editable; the PDF export renders the maths fully |
| Copied engine, not a shared package with GEM AI | One package both import | A standalone product with no dependency on the platform; the cost is keeping two copies in step |

## 9. Limits

- **One person, one computer**: no accounts or sharing. Serving it to a team would need authentication in front of it.
- **The model sets the ceiling**: a weak model writes weaker lessons; schema validation guarantees structure, not
  truth. The sources and the "Written from" line are there so a reader can check.
- **Web search quality varies by provider and topic**; without one, lessons come from the model's own knowledge.
- **Equations in Word** are LaTeX text; use the PDF export for typeset maths.
- **Interface in English**; a lesson is written in the language of its topic.

## 10. Configuration

| Variable | Default | Purpose |
|---|---|---|
| `LEARNING_DATA_DIR` | `./data` | Where the database and the encryption key live |
| `LEARNING_ALLOWED_HOSTS` | (none) | Extra host names the app may be reached by, comma-separated, when it's put behind a proxy |
| `LEARNING_RETRY_MS` | `20000` | Pause before retrying a model server that failed |

Everything else (the model, search and video settings) is set on the Settings page.
