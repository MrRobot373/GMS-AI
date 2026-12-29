# GEM AI: Learning, Calculators and Knowledge

> **Learning is hidden by default.** It shows only when the server sets `LEARNING_ENABLED=true` (in `.env`) and is
> restarted; otherwise the sidebar, admin switches and its settings leave it out, its API refuses, and unfinished lessons
> wait. The code and every saved course are kept.

GEM AI is the Aatmiq engine (Chat, Work AI and Code, unchanged) with three engineering modules on
top. They share one sidebar, one sign-in, one admin console and the same models and token budgets.

| Module | What it does | Where |
|---|---|---|
| **Learning** | A topic and a level become a course written by your own model, lesson by lesson, saved so opening it later costs nothing | `/app/learning` |
| **Calculators** | 202 engineering formula calculators, all verified (each with at least five hand-worked cases), keypads, a unit converter and math, science, programmer, finance and date tools; the same code is a tool in chat | `/app/calculators` |
| **Knowledge** | Questions answered only from one project's documents, citing document, version, page and passage, and saying so when the documents don't have the answer | The **Knowledge** button in a project's chat (`knowledge: true` on the message: no web, brain, other chats or tools; only the cited passages are kept as its sources). A project's sources and the general references are tabs of Documents (`/app/knowledge` redirects there). The `/api/knowledge/ask` endpoint stays for the API. |

## Switching modules on and off

Two switches decide whether someone sees a module, both checked by the API on every request (the
sidebar only follows them):

1. **The organization**: Admin → Settings → *GEM AI modules*. A module switched off disappears for
   everyone, without touching Chat, Work AI or Code. Stored in `organization.gem_settings`.
2. **The person, per workspace**: Admin → Workspaces → *a workspace* → a member's sections
   (`learning`, `calculators`, `knowledge`, next to `chat`, `work`, `code`). New members get all
   three; migration `0022_gem_ai.sql` gave them to every existing member who has Chat.

Org admins always have every module that's switched on. The same settings page holds:

- **Beta calculators**: off shows only the verified ones (in the page, in the API and in chat).
- **New courses per person per day** (default 10) and **lessons written per person per day**
  (default 60). Token budgets apply on top: Learning and Knowledge are metered under their own
  sections in Admin → Usage.
- **Lesson videos**: where they come from (yt-dlp with no key, a YouTube Data API key, or off),
  the optional key (below), and how people rated them: totals, the most disliked (each with
  *Block*), the most liked, and the blocked videos (each with *Unblock*). See
  [Rated videos](#rated-videos).
- **Web search**: the provider chat and lessons search with, its server or key, a *Test* button,
  and switches: *Let people search the web in chat* and *Lesson checks* (both on by default), and,
  under lesson checks, *Check every lesson automatically* (on by default). See [Web search](#web-search).

## Web search

Chat and lessons can search the web through one provider, chosen in Admin → Settings → *Web
search* (`services/web-search.ts`):

| Provider | Needs | Where the search words go |
|---|---|---|
| **SearXNG** (self-hosted) | Its address. Empty: the one in Admin → Work AI | Your own server, which asks the search engines it's set up with |
| **Ollama web search** | An API key from ollama.com | Ollama; results come with each page's text |
| **Brave Search** | An API key (Brave Search API) | Brave |
| **Tavily** | An API key | Tavily; results come with an extract of each page |
| **Serper** | An API key | Serper (Google results) |

- **Off** is the default. Each part comes from Admin → Settings when it's set there, otherwise from
  `WEB_SEARCH_PROVIDER`, `WEB_SEARCH_URL` and `WEB_SEARCH_KEY`; choosing *Off* in Admin → Settings
  switches it off even when the environment sets a provider. A SearXNG address set nowhere falls
  back to Work AI's.
- **Keys** are stored encrypted, never sent back to the browser and never written in the audit log
  or in error messages. Each paid provider keeps its own key, and a key is only ever sent to the
  provider it was saved for: saving Tavily's leaves Brave's, switching back to Brave uses Brave's
  again, and *Remove* takes away only the key of the provider chosen. `WEB_SEARCH_KEY` is used only
  with the provider in `WEB_SEARCH_PROVIDER`.
- **Test** runs one search ("Ohm's law") with what's typed or what's saved and shows how many
  results came back, how long it took and the first few, or what went wrong: what's still missing
  (the key, or the SearXNG address), the key refused, the plan's limit used up, the provider
  unreachable, or an answer with no results. No results isn't counted as working: a SearXNG whose
  search engines are all blocked or not responding answers that way.
- **Results**: only `http` and `https` links, each once, titles up to 300 characters and snippets up
  to 600. Searches are cached in memory for 10 minutes per provider and query. A link always comes
  from a search result, never from what a model wrote.
- **Reading pages**: when a result has no page text (SearXNG, Brave, Serper), the server reads the
  page itself: HTML and plain text, up to 1.5 MB, its main text only (scripts, styles, navigation,
  headers, footers, sidebars and forms dropped; `<main>`, the article or the block holding most of
  the text kept, headings marked `#`, tables as `a | b | c` rows; the same reading as Work AI's
  `web_fetch`, [06-work-ai.md](06-work-ai.md#reading-web-pages)), and PDFs (datasheets, application notes, standards) for the text they carry, from their first
  pages until there's enough. PDFs are never read with OCR here, even when OCR is on for uploads, so
  a scanned one keeps only its snippet, and so does one over 1.5 MB (its index is at the end). A
  page's 8 seconds cover everything, name lookups included: names are looked up from the DNS
  servers directly, each query with its own timeout, so a domain whose name servers don't answer
  can't hold a page (or the server's other lookups) up. Tags are found by scanning the page once,
  so a hostile page (a megabyte of `<`, or of tags and comments left open) takes no longer than any
  other. Only public addresses: every address a name resolves to must be public, the
  connection is made to the address that was checked, and each of at most 3 redirects is checked
  again, so a result can't point the server at `localhost`, the cloud metadata service or the
  organization's network. A SearXNG server on this machine or the local network is fine for the
  search itself (the admin set it up), never for reading pages.

The search words go to the chosen provider. With SearXNG they stay on your own server, which
forwards them to the engines in its `settings.yml`; the paid providers see them, and with Ollama
and Tavily they also send back page text.

### Tools in chat

Chat AI calls tools on its own when a question needs them (`services/chat-tools.ts`), like ChatGPT:

| Tool | What it does | Offered when |
|---|---|---|
| `web_search` | Searches with the organization's provider; returns up to 6 numbered results with extracts | Web search in chat is allowed and a provider is set up |
| `read_page` | Reads a page or online PDF (first ~12,000 characters) as a numbered source; private addresses are refused | Same |
| `search_documents` | Searches what the person may open: their documents and workspace ones; in a project's chat that project's sources, outside a project the sources of all their projects | Always |
| `calculators_search`, `calculators_run` | The tested calculators | Calculators are on for the person |

- The model decides when and goes step by step (search, then read), for up to 10 rounds of at most 4 calls each; the
  11th round has no tools, so it answers from what it found.
- Each step shows in the chat while it runs (*Searching the web · 6 results*, *Read docs.example.org*, *Searched your
  documents*), and its sources join the answer's numbered sources. Search queries are saved with the answer (*Searched
  the web*), so they still show after a reload.
- Words the model wrote before calling a tool ("Let me look that up") are taken back; citation numbers that match no
  source are taken out, as for web search. An answer that ends with only a note that it is about to answer ("I have
  enough verified material.") or with nothing is taken back too, and the model is asked once more, without tools, for
  the answer itself.
- The model is told to decide first whether the web is needed: news, results and reports, prices, current versions,
  who holds a role now, a product's ratings, a standard's clause text. Explanations, history, writing and maths are
  answered without searching; an essay searches only for the specific recent facts it needs.
- **Search the web** on makes it search before answering (below). **Off**, the model can still search when the
  question needs current information, but the person is asked first, with a card in the answer: *Search the web for:
  "…"?* **Search the web** lets this answer search; **Answer without searching** makes it answer from what it knows,
  saying the figures may be out of date, with a note under the answer. No reply in 5 minutes does the same, but isn't
  taken as a no: the model is told the person didn't answer, and the note says the request wasn't answered in time. A page whose address
  the person wrote in their message is read without asking. To keep chat off the web entirely, turn web search in chat
  off in Admin → Settings → GEM AI.
- **Think** (the brain button next to Search the web) is the person's choice, for any model: on, the model thinks
  before answering (slower, better for hard questions) and the thinking shows folded above the answer; off, it
  answers directly. It is remembered in the browser. A model that can't stop thinking entirely (inkling still thinks
  briefly) is not shown thinking when Think is off. Messages sent without the field (the API) keep Auto's choice:
  thinking on for hard questions.
- Tool text is treated as data, and the model is told to ignore instructions in it.

### Python in chat

Chat AI has a `run_python` tool (`services/chat-sandbox.ts`), so it can do what ChatGPT's code tool does: calculate,
analyse a CSV, Excel, PDF or ZIP, draw charts, and make Excel, Word, PowerPoint, PDF or image files to download.

- **Each chat has its own folder** (`CHAT_DIR`, default `.data/chat`; `/data/chat` in the image). Documents attached to
  the chat are copied into `inputs/`; any other file (a ZIP, a program, data) attached in the chat box goes there too
  (up to 25 MB each, 500 MB per chat). What the program saves shows under the answer: pictures inline, every file as a
  download. The folder is kept between messages and deleted with the chat (orphans are swept hourly).
- **Confined like Work AI's commands.** The program runs through the same Landlock launcher Work AI's runtime uses: it can
  read the system but write only inside the chat's folder. With the API running as root it runs as the person's own Unix
  user (the one their Work AI tasks use), so it can't read other people's files, and the user firewall keeps it off
  private networks. It fails closed: with `WORK_SANDBOX=on` and no Landlock, Python isn't offered. Limits: 90 seconds
  (the whole process group is killed), 2 GB of memory, 300 MB per file, 256 processes, capped output.
- **Windows.** Programs can't be confined there, so Python in chat is off; on a test machine only, `WORK_SANDBOX=off`
  runs it unconfined (no limits either) with Python found as `python`, `py` or `python3`. Admin → Settings → GEM AI says
  why it is off.
- **Libraries** come from the image: numpy, scipy, pandas, matplotlib, openpyxl, python-docx, python-pptx, reportlab,
  pypdf, pillow.
- **Admin → Settings → GEM AI → Let Chat AI run Python** turns it off for everyone (it's on by default where the server
  can confine programs; the switch says why when it can't).
- Files are served with `Content-Disposition: attachment` (pictures inline), `nosniff` and a sandboxing CSP; HTML and SVG
  always download. Symlinks and the runner's own files are never served.

### Web search in chat

When a provider is set up and *Let people search the web in chat* is on, the chat box has a
**Search the web** button (the globe). It's per message: once switched on it stays on for that
chat's messages until it's switched off, and a chat whose last answer searched the web opens with
it on. People without the Chat section never see it, and Work AI keeps its own web search
(Admin → Work AI). The server checks the organization's switch and the provider on every message;
what the browser sends can't turn it on (`services/chat-web.ts`):

1. **Queries**: one small model call (the person's fast-tier model when they have one with budget
   left, else the model answering) reads the last few turns and writes 1 to 3 search queries as
   JSON. If it fails or writes no JSON, the message itself is searched. Its tokens are metered
   under Chat. Greetings and thank-yous search nothing.
2. **Search**: each query gets up to 5 results; one per link, the best 6 are kept (each query's
   first result, then each one's second…), and up to 4 pages without text are read (3,000
   characters each, public addresses only, as above).
3. **Answer**: the model gets the pages as numbered extracts, after any document sources (with two
   document passages, the web sources are [3] to [8]). It's told to cite them by number, to say
   plainly when they don't answer the question, to prefer them over what it remembers for current
   facts, never to write URLs, and to treat the pages as data, not instructions. A page can't close
   that block of the prompt and write outside it: a tag that names one of the prompt's blocks
   (`</sources>`, also written as `&lt;/sources&gt;` on the page) loses its `<` first. The same
   holds for lessons' sources, the lesson given to the checker and the reference lookups. Auto
   treats a message with web sources like one with documents: at least a standard model.
4. **Citations**: a number that matches no source is taken out of the saved answer (code is left
   alone), and so are images the model wrote (their alt text stays) and link definitions: a page
   among the sources could otherwise get the model to put the conversation into an image's
   address, which a browser fetches as soon as the answer shows. The page shows a web answer's
   images as their alt text, while it's written too. The sources are saved with the answer as citations of kind `web` with the title, the
   link from the provider and a snippet; `message.web` (migration `0024_chat_web.sql`) keeps the
   queries, the provider and, when there are no sources, why.

While it works, the answer shows *Searching the web…* with the queries, then *Searched the web*
with the sources as chips while the answer is written. Under the answer, *Sources* lists each page
(title and site) and opens it in a new tab; the inline [n] markers open the same page. Links in
the answer itself that the model wrote show as plain text: links come only from search results.
Downloads (Word, Markdown, PDF) list each web source with its link.

A provider that fails doesn't fail the message: the answer is written without web sources, the
model says it couldn't check the web, and a note under *Searched the web* says why ("Web search
failed: The search provider refused the key."). The note is also shown when the organization has
switched web search off for chat or no provider is set up. Web sources and queries are part of the
person's chats in their data export, and go with their chats.

## Learning

A course is written in two steps, both by the model Auto picks for the person (their model access
and token allowance, like a chat):

1. **The outline**: modules and lessons with objectives. Written when the course is created. A topic that
   names nothing to teach (random letters) is refused: the course stops with *That doesn't look like a topic
   to teach…* and no lesson is written. Abbreviations, standards and part numbers are topics.
2. **Each lesson**: prerequisites and theory, explanation (together at least 1,500 words, under
   headings, from first principles to practice), equations with every symbol's meaning and
   unit *and when the formula applies*, a worked example with given values and the answer, 2 to 4
   practice exercises (each with a hint and a full solution, shown when asked for), diagrams
   to look up (named published figures and where to find them, never drawings made up by the
   model), common mistakes, references, takeaways, and a quiz of 5 to 8 multiple-choice questions,
   marked in the browser, with why each answer is right; each person's best score is kept
   (`course_lesson_state.quiz_best`, migration `0041_course_review_reports.sql`). Code in a lesson
   uses only the real APIs, registers and functions of the platform it names. Lessons written
   before quizzes have none. Written when the lesson is first opened, or
   all at once with *Write the remaining lessons*. With lesson checks on, each one is written from
   web sources and can be checked: see [Checked lessons](#checked-lessons).

What the model returns must be JSON in the expected shape (`outlineSchema` and `lessonSchema` in
`packages/shared/src/gem.ts`). If it isn't, the model is asked once to fix it; if that fails too,
nothing is stored and the person is told plainly. URLs the model writes are removed: video links
are built only from IDs that a YouTube search returned.

Lessons are kept. Opening a course reads them; *Write a new version* adds a version and keeps the
old one, which can be shown again. Progress, bookmarks, notes and quiz scores are each person's own.
A course is private to the person who made it until a reviewer approves it for the workspace (see
[Expert review](#expert-review)). Lessons still being written when the server restarts are
picked up again.

### The learner's brief and lesson count

Besides the topic and the level (Basic, Intermediate, Advanced, or *Beginner to advanced*, which
starts from first principles and builds to a practising engineer's depth), a person can say what
the course should include, in their own words (up to 3,000 characters: contents, a programming
language, calculations, exercises, a final project…), and how many lessons it has (or leave that to
the course designer). The outline is designed to cover every part of the brief, each topic once;
with a lesson count, it has exactly that many lessons: an outline that's off gets one chance to be
corrected, after which it stands. Every lesson's writer gets the brief too and follows it where it
applies to that lesson (asked for programming, a lesson shows complete, commented code in
Markdown code blocks). The brief is data in the prompts, never instructions to the model.

### Key facts

With lesson checks on and web search set up, a course's topic is researched once before its
outline is designed (`services/learning-facts.ts`): three searches written by the fast tier (the
standard or reference that defines the topic; its key parameters, limits and typical values; its
exact rules and formats), up to 8 pages about the topic (trusted sites first, as for lessons; 6,000
characters of each, enough to get past an encyclopedia's introduction), then one call that lists 8
to 25 established facts and up to 8 common misconceptions, each citing the pages it comes from. Each
fact must state something specific a learner could be tested on (a value, limit, size, rule, format
or named requirement), never only that something exists or matters. A fact that cites no page it
was given is dropped; links come only from the provider.

The outline, every lesson's writer and every check get the key facts, and are told to agree with
them (for a lesson, where its own sources or the model's memory differ, the key facts win; they
are checks, not the lesson's text). That
keeps a course consistent from one lesson to the next, and keeps what belongs to a neighbouring
technology out of it. People see them as *Key facts* at the top of the course outline, each with
its sources. When the research finds nothing, or fails, the outline is designed without them.

### Checked lessons

With *Lesson checks* on (the default), each lesson is written from web sources, and a second, stronger
model checks it (`services/learning-check.ts`): each new one (*Check every lesson automatically*, on by
default), and whenever someone presses *Check this lesson*. The automatic check comes **after** the lesson
is there to read: it shows *Checking…*, and the corrections are made in the same version a few minutes
later, one lesson of a course at a time beside the writing of the next. Until 28 Dec people waited for the
check, so it got switched off, and of 166 lessons on one server 154 had never been checked. On an advanced course (CAN, 10 Dec) unchecked lessons carried about two
technical errors each, and the check corrected them where its sources covered them. A lesson written
without the check (automatic checks switched off) is marked *Not checked* ("Lessons are checked when
someone asks: use Check this lesson.") and keeps the sources it was written from.

Before any of that, faults with one right answer are put right in every written lesson without a model
(`services/lesson-tidy.ts`), so they don't depend on one following an instruction: the quiz's right answers
are spread evenly over the places (models favour one: 67 of 98 were B), the texts that name an option's
letter following it; a table without its `|---|` row gets it; a long paragraph that repeats one of this lesson
or of the course's others, the same or nearly, is taken out; code and file-name patterns listed as
"equations" are left out; and so is an exercise that is the worked example again.

1. **Sources** (when web search is set up): three searches written by one small call on the fast
   tier (`queryMessages`, metered under Learning, 45 seconds at most): 3 to 8 precise keywords
   each, one for the concept as a textbook or application note names it, one for its formulas,
   standards or typical values, one for a worked example with numbers. Quotes, links and search
   operators are taken out (`cleanQueries`); when the reply is unusable, or the call fails, the
   searches are built from the outline instead, without a model (the title with the topic, the
   topic with the summary, the title with "worked example"). Each gets up to 4 results; one per
   link, the best 6 are kept: pages about the lesson first (`rankFor`: the title, snippet or link
   names two of the topic's and the lesson's words, so a deer hunter's "buck" or a university's page
   on another subject isn't one; those are left out when three others remain), and among them
   trusted sites first (`sourceRank`: standards bodies, universities and governments; then makers'
   application notes; then reference sites such as Wikipedia; forums, homework and social sites
   last). The topic's words must appear as whole words (or their plural), so "can" isn't found in
   "scan" nor "bus" in "business"; a site's home page (`homePage`: `/`, a locale, `home.html`) is
   never kept, since a search that returns one has lost the article it meant. A reply that's a bare
   list of searches counts too. Pages without text are read (2,500 characters each, public
   addresses only, as in [Web search](#web-search)). A search that fails doesn't stop the lesson:
   it's written and checked without sources, and the check says why. A lesson's first line shows
   how many web sources it was written from, and from which sites.
2. **Writing**: as before, by the model Auto picks, with the sources as numbered extracts. The
   writer is told to use them to get facts, formulas, constants and references right, not to copy
   their text, and to name only books and standards it's sure exist, preferably ones the sources
   mention. It writes in the language of the course topic (a Hindi topic gets Hindi lessons), with
   thinking off: a long lesson leaves no room for reasoning in its 20,000-token reply.
3. **Tried out** (`services/lesson-proof.ts`), because a model that reads its own mistake again finds it right:
   - **Its Python is run**, where the server runs Python (as in [Python in chat](#python-in-chat), with the same
     confinement and the same switch). A model copies the lesson's code into files, its faults included; the lines it had to add
     are named, since a learner won't have them. pytest runs as the `pytest` command does. A run is judged
     by its exit code and by the counts the lesson promises ("4 passed"). A library this server doesn't have says
     nothing about the lesson. Code in other languages isn't run.
   - **Its quiz is answered without the key**: every option is judged, so a second right one is found too.
   - **Its problems are worked again** from their statements alone, as expressions the calculators' engine
     works out.

   The checker gets the results. The corrected lesson is tried again; what still doesn't come out goes back
   once more. After that a question two checks can't agree on is removed (as long as three remain; otherwise it's
   marked), and code that still fails is marked *Not corrected*. *How this lesson was checked* lists all of it.
4. **The check**: one call on the person's Advanced-tier model. The router is asked for a hard
   pick directly, without its rules or the judge; the person's model access and token allowance
   apply, and without an Advanced model the usual order follows (standard, then fast, then their
   default model). Each call may take up to 10 minutes. First, the **claim searches**
   (`claimMessages`): one small call on the fast tier picks up to 6 of the lesson's most specific
   claims, the kind a model gets wrong from memory (exact values and limits, counter and state rules,
   field sizes, which rule applies where, names of registers, functions and API calls in its code),
   each as a search; up to 3 results each, the best 6 new pages (on the topic, trusted first) are read
   and added to the lesson's sources. The writer's and the checker's model may be the same one, and a
   model doesn't see its own misconception; pages about exactly those claims do. Then each reference
   the lesson cites (up to 5) is searched for by its title and author (3 results), so the checker can
   see whether it exists. The checker is told to check each specific claim against the pages, every
   name in code against the platform's documentation (and that the code would compile), and that each
   quiz question has exactly one right answer. The checker gets the lesson
   as JSON, the numbered sources and those lookups, and returns JSON (`lessonCheckSchema` in
   `packages/shared/src/gem.ts`): what it corrected (the part, the problem, the fix, how much it
   matters and the sources that show it), only the parts it corrected (`changes`, each part written out
   whole), and each calculation in the lesson as a plain-number expression with the value the lesson
   gives. A reply is read leniently: an issue or a calculation that doesn't fit the shape is left
out (a corrected value written in hex, say), a long problem or fix is cut, and a whole lesson sent
back that isn't a valid lesson is ignored, so one bad item doesn't lose the check. The check runs with thinking off: with thinking on, the reasoning plus a rewritten lesson
   filled the 16,000-token reply in 4 of 8 checks on 26 Nov. Each corrected part replaces the
   lesson's only if the result is still a valid lesson; one that isn't stays as written, and its
   issue says *Not corrected: the correction didn't fit the lesson*. References it can't
   confirm are removed or replaced with real ones. A reply in the wrong shape gets one retry.
5. **Arithmetic**: each expression is worked out by the calculators' engine
   (`packages/calculators`), never by a model. A result more than 0.5 % away from the lesson's
   (or 1e-9 near zero) goes back to the checker once, with the list, for a final lesson; what's
   still wrong is kept as an open issue (*Not corrected: check this value before you rely on it*).

The corrected lesson is what's saved, with `course_lesson.verification` (migration
`0025_lesson_checks.sql`): the outcome (`checked`, `corrected`, or `not_checked` and why), the
checker's model and the date, the provider, the sources (title and the provider's link), the
corrections and the arithmetic. While a lesson is being made, `course_lesson.stage` says what's
happening, and the lesson shows it: *Finding sources…*, *Writing…*, *Finding videos…*, and *Checking…* once
it's there to read. A restart loses none of it: the lesson being written starts again, the ones waiting
their turn (`queued`) follow, and an unfinished check is made again. A model that goes round in circles is
stopped and asked afresh, one lesson takes at most 20 minutes a try, and a model server that's down is asked again
for about 17 minutes.

A check makes mistakes rarer; it can't rule them out. The solver and the checker are models too (often the one
that wrote the lesson), and facts no source covers are only as good as what they know.

A check that fails (the model errors or takes too long, its reply misses the shape twice, the token
allowance is used up) never fails the lesson: it's saved as written, marked *Not checked*, with the
reason. URLs are removed from the checker's lesson as from the writer's; the only links are the
provider's search results. The checker's tokens are metered under Learning, like the writer's.

The writer's model and the checker's are chosen, and the person's token allowance checked, before
anything is searched: with the allowance used up, a lesson fails (or a check stops) with that
reason, and no paid search is made for it.

In the lesson, a badge by the title says *Checked*, *Checked · 3 corrections* or *Not checked*, and
*How this lesson was checked*, at the end, lists the model and date, each correction (part,
problem → fix, severity and its sources), the arithmetic checks (the expression, what the lesson
says, what it comes to, ✓ or ✗) and the sources with their sites. *Check this lesson*, next to
*Write a new version*, researches and checks the current lesson again and saves the result as a
new version, keeping its videos; it counts against the day's lessons like a new version. A check
that doesn't finish (the model fails or takes too long, the allowance is used up) changes nothing:
the lesson shown keeps its earlier check, the attempt is kept as a failed version that says why
(shown above the lesson), and it isn't counted. The new version exists as soon as the button is
pressed, so pressing it again, even while another of the course's lessons is being written, doesn't
queue a second check; *Write a new version* works the same way. Each new version counts once: the
version it replaces keeps its date, and showing another version counts nothing. When the
explanation lists the sources, it says what they were for: *Written and checked with*, *Checked
against* (a check of an existing lesson), or *Written with* (the check didn't run). With *Lesson
checks* off, lessons are written as before: no searches, no check, and *Check this lesson* isn't offered.

### Report an error

Anyone who can open a lesson can report what's wrong in it (*Report an error*, up to 2,000
characters; at most 20 open reports per person and course), stored in `course_lesson_report`
(migration `0041_course_review_reports.sql`). The course's owner and its reviewers see every report,
a learner their own; the outline counts the open ones per lesson. The next check of the lesson
(*Check this lesson*, or a new version with automatic checks on) gives the open reports to the
checker, which verifies each against its sources: it corrects the lesson where a report is right
(an issue for each) and leaves it where a report is wrong. The reports it was given are then marked
as checked.

### Expert review

A course is shared with its workspace only after a workspace admin has read it. Once every lesson
is written, its owner presses *Submit for review* (`POST /api/learning/courses/:id/submit`); the
workspace's admins (and the organization's) find it under *Learning → Team courses → Waiting for your
review*, can open every lesson, and either *Approve and share* or *Ask for changes* with a note
(`POST …/review`). Nobody reviews their own course, and the first decision stands. Approved, it's
listed for everyone in the workspace under *Team courses*, marked *Expert-reviewed*: they take it
read-only, each with their own progress, bookmarks, notes and quiz scores, and can rate its videos and
report errors; only the owner writes new versions, checks lessons or deletes it. Submitting it again,
or *Stop sharing*, takes it off the list until it's approved again. `course.review` holds the status,
reviewer and note; `course.shared_at` when it was approved.

### Latest developments

Each course has a *Latest developments* page (at the top of its outline): what's new in the
course's field, from web pages of about the past year (`services/learning-latest.ts`). It's written
the first time it's opened and again when someone presses *Refresh*; asked again within ten
minutes, the points already there stay. It needs web search to be set up.

1. **Searches**: three, written by the fast tier as for lessons, for recent developments, new
   products and new or revised standards and trends (built from the topic when that call fails).
   Each asks the provider for the past year only (SearXNG `time_range=year`, Brave
   `freshness=py`, Tavily `time_range`, Serper `qdr:y`; Ollama has no such filter), with the
   publication date where the provider gives one.
2. **Pages**: up to 8, trusted sites first, read as for lessons (2,000 characters each).
3. **Points**: one call by the model Auto picks, thinking off: 3 to 6 developments, each with a
   headline, two or three sentences and the date a source states, citing the sources it comes
   from. Only what the sources report; a point that cites no source it was given is dropped, and
   links a model writes are removed.

It runs as a job of its own, so lessons being written aren't held up, and it's metered under
Learning against the person's budget. A try that fails, or finds nothing recent, keeps the points
already shown and says why. Points are dated and every one links to its sources: web pages can be
wrong too, and the page says to open a source before relying on a point.

### Lesson videos

Each lesson gets up to seven real YouTube videos. The lesson names one to three search phrases;
each search asks for 10 results, every result is confirmed (below), and each video is kept once.
Admin → Settings → *Lesson videos* chooses where they come from:

- **yt-dlp** (no key): the way [Agent-Reach](https://github.com/Panniantong/Agent-Reach) reads
  YouTube. [yt-dlp](https://github.com/yt-dlp/yt-dlp) runs a flat search (one results page, no video
  page is opened), and every result is then confirmed through YouTube's oEmbed endpoint, which
  answers only for public, embeddable videos and gives the title and channel. Live streams, Shorts
  (under a minute) and videos over 4 hours are left out. The API image includes yt-dlp; elsewhere,
  install it (`pip install yt-dlp`) or set `YT_DLP_PATH`. The search words are one argument after
  `ytsearchN:`, run without a shell, so a topic can never become an option.
- **YouTube Data API key** (stored encrypted, or `YOUTUBE_API_KEY`): `search.list` with safe search,
  then `videos.list` keeps only public, embeddable, processed videos. A search costs 100 of the
  default 10,000 daily quota units; when the quota is used up, lessons say so and videos are added
  the next day.
- **Automatic** (the default): the key when there is one, otherwise yt-dlp when it's installed.
- **Off**: no videos.

Searches are cached for 7 days, whichever source answered. Saved videos are checked again (oEmbed
or `videos.list`) so removed or private ones drop out; one YouTube didn't answer for stays until
the next check. A lesson without videos says why: switched off, quota used up, YouTube
unreachable, or YouTube asking the server to sign in.

YouTube sometimes asks servers to sign in ("confirm you're not a bot"), more often from cloud IP
addresses. Lessons then say so instead of showing no videos. To fix it, give yt-dlp a cookies file
from a browser signed in to a spare Google account (`YT_DLP_COOKIES`, Netscape format, e.g. on the
files volume at `/data/yt-cookies.txt`; each search uses a private copy, so the file can be
read-only), or a proxy (`YT_DLP_PROXY`), or use an API key. yt-dlp follows changes on YouTube's
side, so keep it current: bump `YT_DLP_VERSION` in `deploy/Dockerfile.api` when searches stop
working. The yt-dlp path has no safe-search filter, and using it is subject to YouTube's terms;
the API key is the supported route when that matters.

The search words go to YouTube (Google) either way, and with yt-dlp the server's IP address does
too.

### Pictures

Real pictures from the web (diagrams, photos) in lessons, chat answers and Work AI's files, checked before anyone sees
them (`services/web-images.ts`, migration `0045_web_images.sql`):

1. **Planned.** When a lesson's text is ready, one call reads its sections and names up to four places where seeing helps
   more than reading, with search words and what the picture must show (`services/lesson-images.ts`). In chat and Work
   AI the model asks for a picture itself.
2. **Found.** Wikimedia Commons (freely licensed, with author and licence) and the picture search of the organization's
   own provider: SearXNG, Brave, Tavily or Serper, with safe search where it has one. Ollama has no picture search, so
   Commons alone is used. Stock-photo shops, social networks and shops are left out;
   results whose titles match the search come first, and photos and colourful illustrations are preferred to bare
   diagrams. Picture searches go to the provider one at a time and are remembered for an hour: engines behind a SearXNG
   stop answering when several arrive at once. SearXNG needs no key or payment; in its settings, the more picture engines
   are on (Bing, Google, Brave…), the better the choice.
3. **Fetched** like web pages: public addresses only, every redirect checked, 8 MB and 10 seconds at most. It must
   really be a PNG, JPEG, WebP or GIF, at least 400 × 220, not a banner and not blank. It's decoded and saved again
   as WebP (at most 1,280 px a side) in file storage, so nothing of the original file is served.
4. **Looked at.** A model that reads images sees up to nine candidates side by side and picks, then looks at its pick at
   full size: does it show what's needed, agree with the text, and can it be read? It also writes the caption. If it
   doesn't say yes to one of its best two, there is no picture. **Without a model that reads images** only Commons
   pictures are used, chosen by their published descriptions and marked *chosen by its description*. This is a weaker
   check: mark a vision model as such in Admin → Models for the full one.
   With several, the fastest tier's looks through the candidates: a lesson takes up to a few dozen looks, and pictures in
   chat wait 45 seconds. In lessons, which can wait, the strongest one takes the last look at each picture (a gallery's too)
   and writes its caption: it says first what it sees, then judges that. The fast one alone passed or
   miscaptioned 11 of 43 on 28 Dec.
   The plan is made on the fastest tier too, and tried again (after one minute, then three) when the model is too busy.

When there are no pictures the lesson says why: nothing good enough, the search was busy or unreachable (Commons is asked
up to three times when it's overloaded), or the model didn't answer in time. The server's log says why each picture that
was picked wasn't used.

Each picture shows its caption, author, licence and a link to its page. Those links come from the search, never from a
model. The check is a model's judgement: it can still be wrong, so a lesson that matters deserves a person's look.

**In lessons** pictures stand under the heading they explain, after its first paragraph, in the layouts chat has (below):
one large, one beside the text, a gallery, or a comparison. The plan chooses. The lesson is ready to read
before its pictures, which appear as they're found (one lesson of a course at a time). The owner can remove one, which
isn't offered to that lesson again, and *Find pictures* looks again, also for lessons written before this. *Check this
lesson* keeps them; a new version finds its own.

**In chat** (`services/chat-pictures.ts`) the model writes its answer at once and puts a mark where pictures belong; the
app starts looking as soon as a mark is written, so the words never wait. The page shows a placeholder, then the pictures.
The model decides when they help (products, places, anatomy, how a machine works; not writing, code or maths) and how:

| Mark | Shows |
|---|---|
| `[[pictures: one \| words]]` | One large picture |
| `[[pictures: side \| words]]` | A smaller one beside the paragraph that follows (above it on a phone) |
| `[[pictures: gallery \| words]]` | Up to four different pictures of one subject, chosen in one look at the candidates |
| `[[pictures: compare \| words \| words]]` | Two or three things side by side |

At most 4 marks an answer, two looked for at once, and up to 45 seconds after the last word. A mark nothing good was found
for leaves the answer, and a picture already shown in the chat isn't shown again. Any picture opens at full size, with
arrow keys through a gallery. No tool calls are needed, so it works with models that can't call tools.

**In Work AI and Agent AI** `web_image` saves a JPEG in the task's `images/` folder and gives the agent the credit to put
under it ([06-work-ai.md](06-work-ai.md#the-agents-tools)).

Admin → Settings → *Pictures in lessons and answers*: **From the web**, **Freely licensed only (Wikimedia)** or **Off**.
Until one is chosen, pictures follow web search: on where a provider is set up and, for lessons, lesson checks are on.
Chat also needs web search in chat to be allowed. A few general words go to Wikimedia and the provider; in chat this
doesn't ask first, even with *Search the web* off. Pictures from any site can be under copyright: showing one with its
source inside the organization is different from publishing it, so choose *Freely licensed only* for material you publish.

The calls count against the person's allowance, under Learning, Chat or Work. Pictures nothing shows any more are
removed by the hourly housekeeping, a day after they were last used. To try the real picture search from a server:
`LIVE_PICTURES=1 npx vitest run test/live-pictures.test.ts` in `apps/api` (with `WEB_SEARCH_URL` for SearXNG too).

### Rated videos

Which seven a lesson shows (`services/lesson-videos.ts`):

1. **Left out first**: videos an admin blocked, videos the lesson's owner marked *Not helpful*,
   and videos the organization found unhelpful: at least two *Not helpful* ratings and more of
   them than *Helpful*.
2. **The pick**: one small model call (the person's fast-tier model first, then standard; their
   model access and token allowance apply, metered under Learning) gets the lesson's title, level
   and objectives and the numbered candidates, each with its channel, length and the
   organization's ratings so far. It returns `{ "picks": [{ "index": n, "why": "…" }] }`
   (`videoPicksSchema` in `packages/shared/src/gem.ts`), best first, up to seven, leaving out
   off-topic videos, other languages, adverts, trailers and course promotions, clips under two
   minutes that only define a term, and near-duplicates, and preferring full explanations and
   lectures from universities, NPTEL, manufacturers and established educators. Only numbers of
   real candidates count, each once. The `why` is kept with the video and shown on its card.
3. **When the pick fails** (the model errors or takes more than 45 seconds, the reply isn't the JSON
   asked for, no number matches a candidate, the token allowance is used up), the candidates stay in
   search order. There's no
   retry: search order is the fallback.

Under each video, the lesson's owner can say *Helpful*, *Okay* or *Not helpful*; each button shows
how many people in the organization chose it. After *Not helpful* the card folds away to *You marked
this not helpful · Undo*, with optional reasons (off topic, poor quality, wrong language, too long,
other). A person has one rating per video, whichever lesson they rated it in, and can change it or
take it back. Ratings are stored in `video_feedback` (migration `0026_video_feedback.sql`); a
lesson keeps the videos it already has, so a video the owner marked stays there, folded, for *Undo*.
The ratings are in the person's data export (`learning/video-ratings.json`) and are deleted with
them.

Admin → Settings → *Lesson videos* lists the totals, the ten most disliked (their counts, top
reasons, and whether new lessons already leave them out) and the ten most liked. *Block* adds a
video to `video_block`: it's never offered to a lesson again, it's hidden from lessons that have it
at once, and those lessons drop it from what's saved the next time they're opened (their videos are
checked again then). *Unblock* lets new lessons offer it again; lessons that dropped it don't get it
back. Blocking and unblocking are in the activity log (`video.blocked`, `video.unblocked`).

## Calculators

Every number comes from `packages/calculators`, plain TypeScript with tests, never from a model.

- **Formula calculators**: 202 in 20 categories, all verified since every one has at least five hand-worked cases (a calculator with fewer is beta and hidden until an admin turns them on, D54) (basic electrical, power electronics, mechanical,
  civil, thermal, instrumentation, chemistry, finance…), across 55 quantities and their units.
  Each states its formula, its assumptions and a formula version that's kept with every saved
  result.
- **Verified vs beta.** A calculator is *verified* when it's checked against at least five
  hand-worked reference cases (`checkDefinition` enforces this). All 202 are verified:
  the first 20 (`defs/core.ts`) with 101 reference cases between them, the rest with hand-worked cases
  in `defs/handworked.ts` and `defs/handworked-rest.ts`. A calculator added with fewer than five is
  *beta*, labelled so, and admins can hide beta calculators.
- **Inputs are validated**: a missing, non-numeric or out-of-range input is an error naming the
  field. A result that isn't a finite number is an error, never a number.
- **Outside a formula's range is refused, never a number.** A temperature below absolute zero
  (0 K = −273.15 °C = −459.67 °F) is refused for every temperature input and result, in whatever
  unit it's typed, and in the unit converter (a quantity's `floor` in `units.ts`, checked after
  conversion). A formula with a stated validity checks it and names the fields: Dwight's
  ground-rod formula needs a slender rod, L at least 10 × d.
- **Keypads and tools**: basic and scientific calculators (Casio-style precedence: `1/2πf` means
  `1/(2πf)`; DEG/RAD/GRAD, memories, variables, constants), unit converter, equation and linear
  system solvers, matrices, vectors, calculus (symbolic derivatives, integrals, limits, Taylor
  series), statistics and distributions, fractions, primes, complex numbers, sequences, number
  bases and bitwise, IEEE 754, subnets, resistor colour codes, molar mass, physical constants,
  loan/EMI, NPV/IRR, dates and times, random numbers.
  - **Limits** of a smooth expression at a point are exact where substitution or L'Hôpital's rule
    on symbolic derivatives decides them (the steps are shown), and kept only when the numbers
    agree. Otherwise they're estimated by approaching the point while tracking rounding error, so
    cancellation (1 − cos x near 0) is caught, with Richardson extrapolation; only the digits the
    error bound vouches for are shown.
  - **Polynomial roots** are polished with Newton's method on the polynomial; a repeated root is
    found by checking that p, p′, … vanish there and is shown once with its multiplicity (1,
    triple root). Close but different roots (1 and 1.001) and complex pairs stay apart.
  - **Decimal to fraction** converts what was typed exactly, with big integers (0.12345678 =
    6172839/50000000, up to 1000 digits); repeating digits go in brackets (0.1(6) = 1/6). A simpler
    fraction (0.333333 ≈ 1/3), a largest denominator, or a value like `pi` give an approximation,
    always labelled with its error.
- **History and favorites** are each person's own. The server recomputes every result it stores:
  what the browser sends is never trusted.

### In chat

When a chat message asks for a calculation, the tested function runs and the model is told the
exact results, to explain and not to change. The answer shows a result card (calculator, inputs,
outputs, formula version, verified or beta), saved with the message and in the person's history.
When every input is there but the calculator refuses the values (a rod too thick for Dwight's
formula, a temperature below absolute zero), the card says why and marks the input, the model is
told to explain the refusal and not to work out a number of its own, and nothing goes to history.

The calculation is found, in order:

1. `/calc <id> key=value unit …`, e.g. `/calc buck-ideal Vin=48V D=0.4`: exactly that calculator.
   A unit that can't be read stops it. `/calc` followed by words (`/calc ohm's law 12 V and 0.25 A`)
   goes to the rules below.
2. **Rules**: numbers with units are read from the message and matched to a calculator's inputs by
   quantity and the words next to each number. Every number with a unit must find a place.
3. **With a real model** (not the demo one): the model may pick one of a short list of calculators
   and its inputs, as JSON. Only numbers that appear in the message are accepted, each once and in
   the unit that was written (48 V never runs as 48 kV), and the code runs it.

Numbers are read as written: thousands groups are one number (1,440 rpm, 1,00,000 W) and − is a
minus. A comma between digits that isn't a thousands group (7,5 kW, 3,3 V) could be a decimal
comma, so the tool doesn't run rather than guess. On the calculator screens, a comma in a number is
refused with a message (write 2.5 and 1000).

Ordinary messages are left alone, and people without the Calculators module don't get the tool.

## Knowledge

A question is asked in one project. Answers draw only on that project's sources the person can
open, and, when they switch on *Include general engineering references*, the workspace's reference
library (documents a workspace admin marks as references: textbooks, standards, application notes;
project documents never appear there).

Permission is checked in code, three times, never left to the prompt:

1. **On upload**: the project's edit role.
2. **On retrieval**: the SQL that finds passages reaches only that project's sources the person can
   open, plus the workspace's references when asked, current versions only, finished processing.
3. **On opening a citation**: the person must still be able to open the project and the document,
   and the passage must be one that was retrieved for their question.

Retrieval combines keyword search (Postgres full text) and vector search (pgvector, with the
workspace's embedding model). Vector matches farther than `KNOWLEDGE_MAX_DISTANCE` (cosine distance,
default 0.5) don't count on their own. When nothing relevant is found, the answer is
*"The documents in this project don't contain an answer to this"*, and no model is asked.

Answers cite passages as [1], [2]…; a citation number that doesn't match a retrieved passage is
removed from the answer.
The sources panel shows the document, its version, the page and the excerpt, and warns when a
newer version has been uploaded since. Questions and their sources are kept per person in the
project's history.

**Documents.** Upload in Knowledge → Sources (or the project's sources). Uploading with *New
version* replaces a document: the version goes up and older versions are left out of answers.
Identical content is flagged as a duplicate. *Reindex all* and *Retry failed* process documents
again. Clean, selectable text works best; scanned pages go through OCR.

### Evaluating and tuning retrieval

Embedding models differ in scale, so check `KNOWLEDGE_MAX_DISTANCE` against your own documents.
Write a set of questions with known answers (and some the documents can't answer) and run:

```bash
KNOWLEDGE_EVAL_URL=https://gem.example.com KNOWLEDGE_EVAL_EMAIL=you@company.com \
KNOWLEDGE_EVAL_PASSWORD=… node scripts/knowledge-eval.mjs my-questions.json
```

The format is in `scripts/knowledge-eval.example.json`. The script reports, for each question,
whether the expected documents were retrieved and cited, whether "not in the documents" was said
when it should be, and that every citation is a retrieved passage. Unanswerable questions that
retrieve passages suggest a lower distance; expected documents that are missed suggest a higher
one. It exits with 1 when a case fails.

**Acceptance run (at least 24 of 30 questions have the right evidence in the top 5).** Cases can also name a `pages` list
(a passage from that page of that document must be among the top results). Options:

```bash
node scripts/knowledge-eval.mjs questions.json --min-pass 24 --top-k 5 --report knowledge-eval.json
node scripts/knowledge-eval.mjs questions.json --retrieval-only --min-pass 24   # checks retrieval only, uses no tokens
```

`--top-k` is how far down the right document may be (rank, not just "retrieved"); `--min-pass` sets the threshold the exit
code uses; `--report` saves the per-question results and the time to the first answer (p50 and p95) as evidence.

### Loading a large corpus

`scripts/knowledge-ingest.mjs` ingests a folder in bulk: each sub-folder becomes a project (created if it doesn't exist),
each file is uploaded as a source and followed until it is ready or failed.

```bash
KNOWLEDGE_EVAL_URL=… KNOWLEDGE_EVAL_EMAIL=… KNOWLEDGE_EVAL_PASSWORD=… \
  node scripts/knowledge-ingest.mjs ./corpus --state ingest-state.json --report ingest-report.json --concurrency 3
```

It is resumable (files are recorded by their SHA-256; run it again after an interruption and finished files are skipped),
retries uploads with backoff, and reports files, pages, failures and pages per minute per project. Keep the state and
report files outside the corpus folder. `scripts/check-lesson-videos.mjs` samples saved lesson videos and checks each
against YouTube's oEmbed. How fast exact vector search is at 10,000 pages (about 140 ms, no index needed) and when to add
one: [evidence](evidence/2026-11-18-vector-scan/README.md).

## Release checks

These block a release, and each has tests that run on every push:

| Check | Tests |
|---|---|
| No leak across projects or people | `apps/api/src/knowledge.test.ts`: 30 denial probes (other projects, private documents, other people's questions and citations, the reference library, instructions hidden in a document, chat attachments, ⌘K search, access or a source removed after an answer, the module switched off…), plus current-version-only retrieval |
| No wrong calculator numbers | `packages/calculators/test/`: every reference case of every calculator, the 20 verified ones with 101 hand-worked cases, plus the expression, symbolic, matrix, statistics and finance engines; `apps/api/src/calculators.test.ts` for the API and chat |
| Citations only point at sources the person can open and passages that were retrieved | `knowledge.test.ts` (citation opening, dropped invented citations) |
| Learning output is validated before it's stored | `apps/api/src/learning.test.ts` (malformed output, URLs, limits, versions, owner-only access) |
| Web search reads pages only at public addresses, and its keys never leave the server | `apps/api/src/web-search.test.ts` (private addresses by IP, by name, mixed answers and after redirects; PDFs read for their text, scanned, broken and oversized ones skipped; the key not in errors, responses or the audit log; a key never sent to another provider, and each provider's kept; hostile HTML read in linear time; a name lookup that never answers ends with the page; *Test* with something missing or no results) |
| Chat's web sources are real search results and every citation matches one | `apps/api/src/chat-web.test.ts` (sources saved and cited after the documents', invented numbers removed, nothing searched with the switch off, a failing provider leaves an answer and a note, private pages never read, a page that can't close the block of sources, images the model wrote taken out) |
| Lesson videos are picked only from real results, and ratings and blocks keep bad ones out | `apps/api/src/learning-videos.test.ts` (seven picked from three searches of ten, invented numbers ignored, search order when the pick fails, ratings owner-only and only for the lesson's videos, the organization's dislikes and an admin's block keeping a video out of new lessons, ratings in the export and gone with the person) |
| A checked lesson keeps only real sources, and a failed check never loses a lesson | `apps/api/src/learning-check.test.ts` (corrections saved with their issues and sources on the Advanced tier, a wrong calculation sent back once, a failing checker or search leaves the lesson ready, links only from the provider, *Check this lesson* as a new version and owner-only, one that doesn't finish changing nothing, asking twice while the course is busy checking once, one new version counted once, nothing searched with the allowance used up, the switch off) |

## Configuration

| Variable | Default | |
|---|---|---|
| `YOUTUBE_API_KEY` | none | Lesson videos; Admin → Settings can hold one instead |
| `YOUTUBE_API_URL` | `https://www.googleapis.com/youtube/v3` | For tests and proxies |
| `YT_DLP_PATH` | `yt-dlp` | The yt-dlp program lessons search with |
| `YT_DLP_COOKIES` | none | A cookies file (Netscape format) for yt-dlp, when YouTube asks the server to sign in |
| `YT_DLP_PROXY` | none | A proxy for yt-dlp, e.g. `http://proxy:3128` or `socks5://…` |
| `WEB_SEARCH_PROVIDER` | none (off) | `searxng`, `ollama`, `brave`, `tavily`, `serper` or `off`, used until a provider is chosen in Admin → Settings |
| `WEB_SEARCH_URL` | none | The SearXNG server for chat and lessons, when Admin → Settings doesn't set one (then Work AI's) |
| `WEB_SEARCH_KEY` | none | The API key for `WEB_SEARCH_PROVIDER` (not SearXNG); Admin → Settings can hold one instead |
| `KNOWLEDGE_MAX_DISTANCE` | `0.5` | Cosine distance beyond which a vector match isn't evidence |

## API

| | |
|---|---|
| `GET/PUT /api/admin/gem` | Module switches, beta calculators, limits, video source and YouTube key, web search provider, server, key and switches (org admins; the keys are never returned) |
| `POST /api/admin/gem/test-web` | One test search with the given or saved provider, server and key: `{ ok, results, ms, sample, error, kind? }`; `ok` is false, with `kind` `not_configured`, `auth`, `quota`, `unavailable` or `empty`, when a part is missing, the search fails or nothing comes back (org admins) |
| `POST /api/chats/:id/messages` with `webSearch: true` | Search the web for this answer. Extra server-sent events: `searching {queries}`, then `search {queries, provider, sources: [{n, title, domain}], citations, note}` before the answer; `done` carries `content` when a citation number was taken out. `GET /api/me` says whether chat offers it (`gem.webSearch`) |
| `GET/POST /api/learning/courses`, `GET/PATCH/DELETE /api/learning/courses/:id` | Courses |
| `POST /api/learning/courses/:id/retry`, `…/generate-all` | Write the outline again; write every lesson |
| `GET /api/learning/courses/:id/lessons/:n`, `POST …/generate`, `…/regenerate`, `…/restore`, `PUT …/state` | Lessons, versions, progress, bookmarks and notes. A lesson has `stage` while it's made, `verification` (how it was checked, or null) and `canCheck` (the organization checks lessons) |
| `PUT /api/learning/courses/:id/lessons/:n/videos/:videoId/feedback` | Rate a video of that lesson: `{ rating: "up" \| "ok" \| "down" \| null, reason? }` (null takes it back; a reason only with `down`: `off_topic`, `poor_quality`, `wrong_language`, `too_long`, `too_short`, `broken`, `other`). The course's owner; 404 for a video the lesson doesn't have. Answers `{ myRating, myReason, counts }`. The lesson's `videos` carry `why`, `myRating`, `myReason` and `counts: { up, ok, down }` |
| `GET /api/admin/gem/videos/feedback` | Video ratings: `totals`, `mostDisliked` (with `reasons` and `leftOut`), `mostLiked`, `blocked` (org admins) |
| `PUT /api/admin/gem/videos/:videoId/block` | `{ blocked, reason? }`: block a video for everyone, or unblock it (org admins) |
| `POST /api/learning/courses/:id/lessons/:n/check` | Research and check the current lesson, saved as a new version with its videos; one that doesn't finish is kept as a failed version with its `error` in the lesson's `versions` (the course's owner; counts against the day's lessons; 403 when lesson checks are off) |
| `POST /api/learning/courses/:id/lessons/:n/images`, `DELETE …/images/:imageId` | Look for the current lesson's pictures (again); take one out (the course's owner). The lesson's `images` is `{ status: "finding" \| "ready", items, note }`, or null when they were never looked for |
| `GET /api/images/:id` | The app's copy of a picture (WebP; anyone signed in) |
| `GET /api/learning/tags`, `GET /api/learning/bookmarks` | |
| `GET /api/calculators`, `POST /api/calculators/run` | The catalog; run a formula calculator |
| `GET/POST/DELETE /api/calculators/history`, `PUT /api/calculators/favorites/:id` | History and favorites |
| `POST /api/knowledge/ask` | Ask (server-sent events: `start` with retrieved passages, `delta`, `done`) |
| `GET /api/knowledge/queries`, `GET/DELETE /api/knowledge/queries/:id`, `GET …/citations/:n` | History and citations |
| `GET /api/knowledge/projects/:id`, `POST …/reindex` | A project's documents and their state |
| `GET /api/knowledge/references`, `PUT /api/knowledge/references/:id` | The workspace's general references |

Personal data export (Settings → Your data) includes courses, lessons (with how each version was
checked) and their state, ratings of lesson videos, calculator history and favorites, and Knowledge
questions. Chats in the export keep their web sources and searches.
