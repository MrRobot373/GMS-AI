# Learning AI

**Complete, source-grounded engineering courses, written by your own model, on your own computer.**

Type a topic and a level. Learning AI researches the topic on the web, designs a course around what reliable sources
say, and writes each lesson from the best pages it can find: theory from first principles, every equation with its
symbols, units and the conditions it holds under, a worked example with real numbers, practice problems with full
solutions, a quiz that explains its answers, and real YouTube videos. Lessons are saved, so opening one again costs
nothing, and the whole course exports to Word, Markdown or PDF.

It is a single app that runs on your machine. You bring your own keys (any OpenAI-compatible model, a web search
provider, optionally YouTube); they are stored encrypted on your computer and never leave it except to the service
they belong to.

---

## What a lesson contains

Every lesson is written to the same standard, and a reply that doesn't meet the structure is rejected and repaired
before anything is saved:

| Part | What you get |
|---|---|
| **Objectives** | What you'll be able to do afterwards |
| **Theory and explanation** | At least 1,500 words, under headings, from first principles to practice; tables for comparisons |
| **Equations and units** | Each formula rendered, every symbol with its meaning and SI unit, and **when it applies** (no idealised formula presented as universal) |
| **Worked example** | Given values, step-by-step working with units, and the answer |
| **Practice exercises** | 2–4 new problems in rising difficulty, with a hint and a full solution revealed on request |
| **Diagrams to look at** | Only real, published figures with where to find them; never a made-up drawing |
| **Common mistakes and takeaways** | What trips people up, and what to remember |
| **Quiz** | 5–8 questions marked in the browser, each answer explained; your best score is kept |
| **Videos** | Up to seven real YouTube videos picked for the lesson; your ratings steer future picks |
| **Sources** | The web pages the lesson was written from, with their links |

Before the outline is designed, the topic's **key facts** and **common misconceptions** are researched from reliable
sources, so the outline and every lesson agree with them. A **Latest developments** page summarises what's new in the
field from pages of about the past year, each point citing its sources.

## Features

- **Generate from the home page**: a topic, a level (Basic, Intermediate, Advanced, or Beginner to advanced), an
  optional brief ("include code in C, a final project") and an optional number of lessons.
- **Your courses and your progress**: every course with lessons done, quiz scores and where you stopped; search,
  tags, archive, bookmarks and your own notes on each lesson.
- **Write the remaining lessons** in one go, or let each be written when you first open it. You can leave the page;
  writing carries on in the background and resumes after a restart.
- **Versions**: write a new version of any lesson; the old one stays and can be shown again.
- **Export** a course to **Word (.docx)**, **Markdown**, or **PDF** (a print view with the maths rendered), with the
  solutions and quiz answers collected at the end.
- **Works with your model**: OpenAI, OpenRouter, Groq, DeepSeek, Mistral, Together, or a model on your own machine
  (Ollama, LM Studio, vLLM, LiteLLM). An optional cheaper model handles the small jobs (search queries, video picks).
- **Light and dark** themes; responsive down to a phone.

## Quick start

Requirements: **Node.js 22.13 or later** (it includes the SQLite database Learning AI uses; nothing else to install).

```bash
cd products/learning
npm ci
npm run build
npm start            # http://localhost:3100
```

Then open **Settings**:

1. **Model**: pick a preset (or type your server's address), paste your API key, name the model, and press **Test**.
   Use the strongest model you have: lessons are long and exact.
2. **Web search** (recommended): Tavily, Brave, Serper, Ollama web search, or your own SearXNG server. Without it,
   lessons come from the model's own knowledge and say so on the page.
3. **Videos** (optional): a YouTube Data API key, or [yt-dlp](https://github.com/yt-dlp/yt-dlp) installed (no key).

Go back to **Courses**, type a topic, and press **Generate the course**.

### With Docker

```bash
docker build -t learning-ai products/learning
docker run -d --name learning-ai -p 127.0.0.1:3100:3100 -v learning-ai-data:/data learning-ai
```

Your courses and encrypted keys live in the `learning-ai-data` volume.

## What it costs to run

Learning AI has no running cost of its own; it spends tokens on your model and searches on your provider. Per course:

| Step | Calls |
|---|---|
| Key facts | 1 small call (queries), 3 searches, up to 8 pages read, 1 call on your model |
| Outline | 1 call on your model (a second only if the lesson count asked for is off) |
| Each lesson | 1 small call (queries), 4 searches, up to 6 pages read, 1 long call on your model, 1 small call (video pick) |
| Latest developments | 1 small call, 3 searches, up to 8 pages, 1 call on your model (only when you open it) |

Every call is metered locally: **Settings → What it has used** shows tokens by kind, and each course card shows its
total. On the YouTube Data API's free quota (10,000 units a day) a lesson's three video searches cost about 300 units,
so roughly 30 lessons a day get videos; yt-dlp has no quota.

## Privacy

- Runs on `127.0.0.1` only; other computers on your network can't reach it unless you choose to expose it.
- API keys are encrypted at rest (AES-256-GCM) with a key generated on first run, and are never sent back to the
  browser.
- Your courses, notes and progress are a single SQLite file in `data/`. Nothing is sent anywhere except the calls to
  the model, search and YouTube services you configured.

## How it's built

A Next.js 16 app (React 19, TypeScript, strict mode) with its API routes and a background job runner in the same
process, and SQLite built into Node. The writing engine is a set of small, pure modules: prompts, schema validation,
web research and ranking, safe page reading, video picking and export. See **[TECHNICAL.md](TECHNICAL.md)** for the
architecture, the course pipeline, the quality and security design, and the decisions behind them.

```
products/learning/
  src/app/          pages (Courses, a course, Settings, print view) and API routes
  src/engine/       the writing engine: prompts, schemas, research, web search, videos, model connection
  src/server/       database, settings and encryption, the job runner, queries, export
  src/components/   the interface
  tests/            the course pipeline end to end, against a scripted model
```

```bash
npm run typecheck    # TypeScript, strict
npm test             # the pipeline, settings encryption, the API guard, model errors
npm run dev          # development server on http://localhost:3100
```
