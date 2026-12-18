# Work AI

Work AI is the agent section of Aatmiq. A person gives it a goal ("clean up this CSV and chart sales
by region"); the agent plans, runs commands and edits files in a private folder for that task, asks
before anything risky, and leaves the results there to download. Tasks keep running when the browser
is closed, can be continued with follow-ups, and can run on a schedule.

The engine is the Work AI engine, an open-source agent runtime (MIT; see legal/THIRD-PARTY.md),, driven
through our own adapter in `packages/harness` (D1). Nothing in the product depends on the Work AI engine internals
beyond that package.

## For people

| Where | What |
|---|---|
| **Work AI** (sidebar) | Describe a task, optionally add files and pick a model, or leave it on **Auto**: it picks the standard model, or the advanced one with thinking on for hard tasks, and the task keeps it ([how](02-models.md#auto)). Starter prompts help with common jobs. |
| Task page | The live timeline: your messages, the agent's text as it writes, each step (command, file, search, browser action, connector call) with its input and output, approvals, errors. A command that exits non-zero shows as failed with its exit code; a call the agent got wrong and that never ran says **Not run** and why. The agent ends with the key results, the files it made and anything unresolved (pages it couldn't read, approximations, parts it didn't do). |
| Progress panel | The agent's plan with items checked off, status, steps, tokens and timing. |
| Files panel | The task folder: preview text and images, download anything, add files for the agent. Work the agent only needed along the way (checking scripts, temporary data) goes in `scratch/`, listed last. Results stay here; the agent saves to your Documents only when you ask it to. |
| Code tasks | Tasks started from the Aatmiq panel in Aatmiq Code are in the task list too, marked **Code**. Their Files panel lists the Code workspace's files (read only here: change them in the editor). |
| Approvals | Risky steps stop and wait. Approve or reject inline, from the Work AI home ("Waiting for you"), or from the notification. The sidebar shows a badge while anything waits. |
| **Scheduled** | A prompt on a schedule (weekdays at 9:00, every Monday, monthly, hourly or any cron) in your time zone. Each run is a new task. "Run now" for a test. |
| **Skills** | Reusable instructions ("how we write the weekly report"). The agent reads each skill's description and follows it when it fits. Personal skills are yours; organization skills are shared by admins; the **Library** has 59 built-in skills for software, data, documents and business work ([08-skills.md](08-skills.md)). |
| **Connections** | Your own accounts in apps your admin added (Gmail, Calendar, Canva, GitHub…). Connect once; your tasks then act with your access. |
| **In a project** | **New task** on a project page (or a schedule with a project): the task follows the project's instructions, gets a copy of its current sources in `project/` (with a README listing their Confirmed/Assumption/TBD labels), and uses only the connectors the project allows. Save a file or an answer back as a project source; **Share to project** lets the project's people read the task ([03-projects.md](03-projects.md#phase-c-done-work-ai-in-projects)). |

Stopping a task ends its runtime immediately. Sending another message continues the task: the
conversation so far is handed to a fresh runtime and the files are still in the folder.

Tasks are private to the person who started them, unless shared to their project (read-only for
the project's people: they can't send messages, approve, stop or add files). Usage counts against the same token allowance as
Chat (section `work` in usage reports).

### Working in a folder

By default a task works in a private folder: uploaded files are copied in, and results are downloaded. When an admin has
allowed some folders, the task box (Work AI and Super AI) has **Work in a folder**: type the full path of a folder on the
machine Aatmiq runs on, and the task works **directly there**, with no copy: it reads the files that are there, creates
and changes files there, and its Files panel lists that folder.

- The folder must be inside one an admin allowed (**Admin → Work AI → Folders**, or `WORK_FOLDERS` with paths separated by
  `;`). Links are followed first, so a link inside an allowed folder that leads elsewhere is refused. The folder must
  exist (it is never created), and Aatmiq's own data folders (task folders, uploads, chat and Code homes) can't be used.
- One task at a time per folder: a second task in the same folder, or one inside or around it, is refused until the first
  finishes.
- Files can't be attached to such a task (put them in the folder). The project's files, when the task is in a project, are
  read-only copies in the task's private folder, outside yours.
- The task keeps a small `.task/` folder in yours (notes). It makes no Git commits and no stage checklist there.
- **It can change, add and delete files there.** Where programs can't be confined (Windows, or `WORK_SANDBOX=off`) the system
  doesn't keep it inside the folder, only its instructions and the approval rules do. Where they can (Linux, Landlock),
  writes outside the folder are refused. On a server, the task runs as the person's own Unix user, so the operating
  system's permissions on the folder apply too.
- **Where the folder is.** It is a path on the machine Aatmiq runs on. On your own PC that is your PC's folder; on a shared
  server it must be on the server or on a network share it mounts, so team projects can live in one folder everyone uses.

**Where a task may go.** Every engine checks each call before it runs: file tools by their path, commands by the paths
they name (`C:\…`, `/home/…`, `..\..`). The task's working folder and its own task folder are free; program and system
folders (Windows, Program Files, the folders on the server's PATH, `/usr`…) are fine; **Aatmiq's own data** (other tasks'
folders, chat uploads, stored files, Code workspaces, the server's own folder with its `.env`) is refused, and no approval
can open it; anywhere else asks the person first, naming the place. This matters most where programs can't be confined
(Windows, `WORK_SANDBOX=off`): there it is what keeps one person's task out of another's files. A command can still reach
a place through a variable (`$env:TEMP`), so on a shared server use Linux with the sandbox, or containers.

**Undo.** Before the task starts, its folder's state is kept privately (a Git copy in the task's own folder, nothing is
added to yours; `node_modules`, virtual environments and caches aren't kept). The Files panel then lists what the task
changed (added, changed, deleted) with **Undo all** and a per-file undo, once the task has stopped working. Only its owner
can undo. A folder over 20,000 files or 1 GB, or a machine without Git, is skipped and the task says so.

**Shared folder per project.** In **Project settings → Shared folder** a project can have one folder; its Work AI and
Super AI tasks then work there by default, so everyone on the project uses the same files (one task at a time). The task
box has a tick to use a private copy instead. **Browse** next to a path opens a picker that lists only the allowed folders.

**Containers.** Working in a folder isn't available with `WORK_ISOLATION=container`. With Docker Compose, mount the folder
into the `api` container: set `WORK_FOLDERS_HOST` in `.env` and add `-f deploy/docker-compose.folders.yml`.

**On Windows.** Work AI runs each command in a Windows Job, so everything it starts is stopped with it (there is no
sandbox for writes on Windows: keep `WORK_SANDBOX=off` and use it on your own PC). The agent runtime decides whether to
run with `import.meta.main`, which Node only has from 22.18; `patches/` makes it work on older Node 22 too (run
`pnpm install` after updating). `AATMIQ_WINDOWS_JOB=off` uses a plain process runner instead. A task whose commands can't
run at all stops after 3 tries and says why.

## For admins

**Admin → Work AI**

- **Approvals**: *before risky actions* (default), *before every change*, or *never*.
  "Risky" means deleting or moving files, system-level commands (`sudo`, `kill`, `chmod`…),
  `git push`/`reset --hard`, sending mail, commands that switch certificate checks off
  (`pip --trusted-host`, `curl -k`/`--insecure`, `wget --no-check-certificate`, `verify=False`,
  `NODE_TLS_REJECT_UNAUTHORIZED=0`…), and (unless network use is allowed) commands that use the
  network or install packages, plus connector tools that match the connector's rule. PowerShell's own commands count
  the same (`Remove-Item`/`del`, `Move-Item`, `Invoke-WebRequest`/`iwr`, `Install-Module`, `winget install`,
  `Stop-Process`, `-SkipCertificateCheck`…). An approval shows the command or file; the same command approved once in
  a task is approved again without asking (never a connector call, and not after a "no").
- **Web search**: the URL of your SearXNG server, with a test button. Empty turns web search off.
  Searches go only to that server (D27).
- **Browser** (on by default): the agent can open pages in a real browser, click, type and choose
  options, for sites that need JavaScript, logins or forms. See *Browser* below. **Internal sites it
  may open** lists hosts on your private network it may reach anyway (`intranet.acme.com`,
  `*.wiki.acme.internal`); everything else private is refused.
- **Containers** (only in container mode, below): **CPUs** and **memory** per task (default 2 CPUs,
  4096 MB) and **Internet**: *public internet, through Aatmiq* (default) or *none*. Changes apply
  to tasks started afterwards.
- **Let commands use the network**: off by default, which makes network commands ask first.
- **Tasks working at once (organization)** (default 8): what the model server can handle; more
  wait in line, oldest first, follow-ups to finished tasks included. Tasks waiting for someone's
  approval don't count. Idle warm tasks beyond twice this number are stopped, oldest first (a
  follow-up restarts them from history).
- **Tasks per person at once** (others queue) and **how long a finished task stays warm** for instant follow-ups.
- **Connectors**: apps and MCP servers (streamable HTTP) the agent can use as tools. **Add
  connector** opens a catalog of official remote servers (Gmail, Google Calendar/Drive/Docs/Sheets/
  Slides, Canva, Figma, Notion, Slack, GitHub, Jira & Confluence, Linear, Asana, HubSpot, Stripe and
  ~30 more, in `packages/shared/src/connectors.ts`) or takes any custom server. Three ways to sign in:
  - **Each person signs in** (OAuth 2.1, the MCP authorization spec). People connect their own
    account in **Work AI → Connections**, and tasks act with that person's access only. Where the
    service supports dynamic client registration (Canva, Notion, Linear, Atlassian, Figma, Stripe…)
    there is nothing to set up. Google, Slack, GitHub, HubSpot, Box, Zoom and Asana need an OAuth app
    from the admin: the dialog shows the redirect URI (`<app>/api/connectors/oauth/callback`) and
    the steps. Tokens are stored encrypted per person, refreshed when they expire, and revoked on
    disconnect when the service supports it.
  - **Shared token**: request headers the admin enters (stored encrypted, never shown again).
  - **No sign-in**: open servers (DeepWiki, Microsoft Learn, AWS Knowledge, Hugging Face).

  What to set up at each service, Google verification, and the check against the real services:
  [09-connectors.md](09-connectors.md).

  **Approvals** per connector: *ask before changes* (default; tools named `get_*`, `list_*`,
  `search_*`, `read_*`… run freely), *every action*, *never*, or a custom rule of comma-separated
  patterns (`create_*, delete_*`; `!pattern` never asks). **Test** lists the tools (with the admin's
  own sign-in for OAuth connectors).
- **Models**: mark the ones that accept images (**Images** on Admin → Models; detected
  automatically for Ollama, along with the context length). The agent can then look at pictures and
  screenshots (`read_image`).

Who can use Work AI: it must be in the license (`work` section), the model must be enabled for
the *Work AI* section and for the workspace, and members need Work AI enabled on their workspace
membership (org admins always can).

## Model providers and API keys

Any provider in **Admin → Models** works for Work AI, including hosted ones such as **Ollama Cloud**
(type *Ollama*, base URL `https://ollama.com`). A provider can hold **several API keys**, one per line.
Aatmiq uses the current key and, when the provider answers that it has hit a usage limit or isn't
accepted (HTTP 429, 402, 401, 403), rests that key and moves to the next, for chat, Work AI and Code
alike. A rate limit rests a key for its `Retry-After` time (otherwise 15 minutes), a weekly limit for a
day and a rejected key for 6 hours. The provider card shows how many keys are ready and which rest
and why; **Replace API keys** swaps the list without touching models.

Tested with gpt-oss:120b on Ollama Cloud: multi-step tasks with a plan, Python, files, approvals for
package installs and deletions, and the Aatmiq panel writing and testing code.

## How it works

```
 Browser ──SSE──▶ API (Fastify) ── WorkRunner ──spawn──▶ engine --profile sdk (one per active task)
                    ▲    │                                 │  runs as the task's own Unix user,
                    │    └─ Postgres: tasks, timeline,      │  in /data/work/<task>/files,
                    │       approvals, skills, schedules    │  commands confined by Landlock/bubblewrap
                    │                                       │
                    └──── /api/internal/work (per-task token) ◀── models · approvals · web search
```

- **One runtime per active task.** `WorkRunner` (apps/api/src/services/work.ts) starts
  the engine (`--profile sdk`) with a generated Cordis patch (packages/harness/src/work-engine/patch.ts) and talks
  JSON-RPC over stdio. The patch routes models to Aatmiq, adds our plugin, mounts MCP connectors and
  skills, and switches off everything that could reach a third-party cloud (the engine maker's
  accounts and search), install plugins, export telemetry, or run in-process code runtimes.
- **Models go through Aatmiq.** The runtime's only model provider is
  `/api/internal/work/llm/v1` (OpenAI-compatible). There we check the license and quota, swap in the
  real model and provider key, stream the response through, meter usage (section `work`) and forward
  the text to the browser as it's written. The runtime never sees provider keys. For models that
  can switch thinking, every call carries the switch: on when Auto judged the task hard, off
  otherwise.
  Busy servers ("temporarily overloaded", 5xx) get up to three calm retries before the runtime sees
  an error; a call that hasn't started answering in 150 s, or goes quiet that long mid-answer, is
  cut and retried. A failure the runtime then retries past doesn't fail the task.
- **Our Work AI engine plugin** (packages/harness/work-plugin/aatmiq.mjs) adds the approval policy
  (`tools/pre-execute` → *ask*), the approval answerer (a person decides in Aatmiq; long-poll; any
  failure counts as *no*), the `aatmiq` web search provider and Aatmiq's `web_fetch`. It also
  smooths over common tool-call slips before a tool checks its arguments (`tools/execute`,
  `work-plugin/tooling.mjs`), and the approval policy judges the call as it will run:
  - a `sandbox_permissions` that asks for nothing (the call's own mode, or a value that isn't a
    mode) is dropped, while a real request to widen still goes to a person; an empty `path` on
    `glob`/`grep` means the working folder;
  - a missing `description` on `bash`, `pwsh` and helper calls (a label for people) is made from the
    command or the request; `path`/`filename` on the file tools is read as `file_path`;
  - one search query or plan step sent as text is a list of one (a plan written as lines, `- [x]`
    checkboxes included, is a list), and a number sent as text (`offset: "20000"`) is a number;
    `todo_write` items get `task` (or `title`, `text`…) read as
    `content`, a missing status as `pending`, and loose statuses (`done`, `in-progress`) normalized;
  - chat-template markers that leak into a call (`<|channel|>`, `<|call|>`, `<｜tool▁call▁end｜>`…)
    are taken out of argument names and values (a command loses everything from the first one; a
    file only trailing ones);
  - a file written with a stray last line from the way the call was made (`"""` that closes nothing,
    a heredoc's `EOF` with no heredoc, `">` outside markup) loses that line; a file name written after
    such a `"""` instead of in `file_path` is used as the name.
- **What the agent is told.** Besides the task, the agent's instructions say: on the web, every
  figure, date, price or specification must come from page text it read with `web_fetch` in this
  task (search results are leads, not sources), it cites a page only if it read it and the page says
  what it's cited for, and when a page can't be read or lacks the figure it says so instead of
  writing an estimate as if it were published; work needed only along the way goes in `scratch/`;
  `documents_save` only when the person asks; and the answer closes with the key results, the files
  made and anything unresolved.
- **Honest steps.** A shell command that exits non-zero is a failed step (`isError`, with its
  `exitCode`), as is one stopped by a signal or its timeout. A call the runtime refused before it ran
  (arguments it couldn't take, an unknown tool) is stored with `notRun` and its reason and shows as
  "Not run: …".
- **The plan stays true.** After 3 steps without a plan update (then every 4), the agent gets a short
  reminder appended to the tool result; it's stripped from what people see. Steps are never ticked
  off for the agent. When a turn ends with steps still open, the agent is sent back to them ("your
  plan still has steps that are not marked done: …"), and again after each round that did some work
  (at most 8 times per message; one round with no tool call is allowed, for ticking off steps already
  done). If it stops with steps open anyway, the task is **failed**, not completed, with the open
  steps named: "Stopped with 3 of 9 planned steps not done: … Send a message (for example
  "continue") to pick up from there." A reply that plainly stops halfway (ending on `:`, `,` or a
  dash, or inside a code block) or one cut at its length limit is sent back the same way, and so is
  a turn the model server ended with an empty reply after real work ("continue from where you
  stopped"); an empty reply with nothing done before it still fails the task. When the agent wrote code
  (`.js`, `.html`, `.py`…) in this message it's sent back **once**, before it finishes, to check its
  work against the request one requirement at a time: use each feature, read what the program
  produces (an exported file, a report, the finished page), check order, totals and wording, delete
  files it made only to signal "done" or to test, and say in its summary how it checked each item
  and what it couldn't. If it never ran or opened the code (a command that runs something, or
  `browser_open`), the same message first asks it to try it. (A live run had called an expense
  tracker finished with a CSV export nobody opened: every row began with a stray quote, so the app
  couldn't read its own export, and the list ran oldest first.) The stored result is this
  message's answer, never an earlier one.
- **Super AI** (docs/20-super-ai.md): the same tasks on the Claude Code engine, plain, in a tab of their own, to compare with this engine.
- **Edits that don't fail on a technicality** (`work-plugin/editfix.mjs`). The stock `edit` tool needs
  `old_string` byte for byte, and 41% of recorded edits failed (183 "not found"). A hook fixes what
  is unambiguous before the tool runs: text that differs only in trailing spaces or indentation, or a
  3+ line block whose first and last lines are right and whose middle is close, is replaced by the
  file's own text, with the new text indented to match, when there is exactly one such place (never
  with `replace_all`, and only for files inside the task folder). A failed edit then says where the
  text really is (closest lines, numbered), that the change may already be there, or, after a second
  miss in a row, to read the file again, since the model's picture of it is stale.
- **Checked before it's called done** (docs/19-work-ai-reliability-plan.md). A Work AI task that asks
  for something to be built (an app, page, script, game; or a long brief) gets an **acceptance
  checklist** before the builder starts: an Advanced-tier model turns the request into items, each one
  thing that is true or false ("a negative amount is refused with a message on the page"), and a
  second call looks for what it missed or invented. Code validates it, numbers the items (R1…) and
  keeps it in `.task/acceptance.json`. The builder is handed it and can't change it; only the checks
  and the reviewer set an item's state. Re-injected after condensing like the files and names.
  - **Checks code decides** run first, in code and for free: a named file or folder is there, a data
    file parses (JSON; CSV read strictly, which catches a stray quote on every row and one character
    per line; HTML with a broken comment or a script it names that isn't there; a script's syntax),
    a page opens in the browser with no script errors, and no leftover files that only said "done"
    (`DONE`, `finish.txt`, test pages, `test.csv`). A fail goes straight back to the builder.
  - **Excel, PowerPoint, Word and PDF files** are checked as carefully as software. A request for
    them ("an Excel workbook, a deck and a report") gets a checklist too, and each file the request
    names is audited by `office_audit.py` of the `document-checks` skill, the same script the agent is
    told to run while it builds: formulas that don't calculate (`#DIV/0!`), a percent format on
    9.37 (shows as 937%), a chart on top of a table or off the slide, empty slides, missing speaker
    notes, a "table of contents" typed by hand, the page count against what was asked, pages that are
    mostly blank, text in a stray script (a Chinese sentence in an English report), leftover template
    text (`{datetime.now()}`), `NaN` and `0.0%`. With a workbook and a deck or report it also checks
    that the figures written in the others are figures from the workbook (check **H2**; a figure that
    isn't there may be derived, so it goes to the reviewer). The reviewer reads the files, renders the
    pages, and recomputes every statement of fact ("West leads", a top 5, a share) from the data.
    Page, layout and recalculation checks use LibreOffice, which the production image installs
    (`--build-arg OFFICE_TOOLS=false` leaves it out: those checks then say what they couldn't check).
    The helper scripts build what these files need: `outline_to_pptx.py` makes real title
    placeholders, native charts (a `chart` block) laid out so they can't overlap a table, and notes;
    `md_to_docx.py` makes a real contents field with page numbers, a cover page, header and
    "Page X of Y", figures with captions and numbered lists that restart.
  - **The reviewer** is a task of its own (hidden from lists; its timeline opens from a link in the
    parent), working on a **copy** of the folder, on a different Advanced-tier model when there is
    one. It gets the original request and the checklist, never the builder's account of what it did,
    and tests each item by using the work: runs it, opens the page, types, clicks, uploads a file
    (`browser_upload`, which also finds a file input hidden behind an "Import" button; `browser_resize`, which tries a phone or tablet size and says if the page then scrolls sideways), reads what the
    program produced (an export: it clicks the button, then reads the file in `downloads/`), and
    reads the page's state. Confirmation dialogs on the task's own pages are accepted and reported.
    It writes `review.json`; a "pass" without written evidence counts as not tested, and a check
    code failed can't be overturned by the reviewer.
  - **Rounds.** What's not right goes back to the builder as a short list (item, what was found),
    up to 3 rounds; then the task ends **completed with what's unmet listed** (`work_task.verification`:
    the page shows "Finished with issues: 7 of 9 requirements met" and each unmet item), never a plain
    "done". A review that never reports (the reviewer fails, or takes over 25 minutes) ends the task
    marked "not reviewed". A message from the person during a review stops it and goes to the builder.
    The reviewer's tokens count in the task's.
  - **Milestone build mode.** With 9 or more items the checklist is grouped into 3 to 8 stages in
    build order. Each stage is built by a **fresh session** whose first message is the request, this
    stage's items, the progress file (`.task/progress.md`, written by the runtime after each stage),
    what the code defines, the files and any notes, with no history of earlier sessions, so no
    session holds more than its stage (and 32K windows stay under their threshold). After a stage the
    checks code decides run on what's built so far (a fail goes back to the builder, up to 2
    times); then the stage is recorded, snapshotted as a git commit in the task's own history,
    `.task/history.git` (a restore point; not restored automatically; a repository the folder is in
    or holds is never touched), and the next stage starts. The full review follows the last.
    Where the build stands (`.task/state.json`) survives a restart.
- **The context window.** Every budget is a share of the model's own context length (Admin →
  Models; `contextBudget` in packages/harness/src/work-engine/patch.ts), so big jobs work on small windows:

  | Window | One reply (max) | Older steps condensed from | Summary (max) |
  |---|---|---|---|
  | 32,768 | 8,192 | 20,276 | 3,276 |
  | 131,072 | 32,768 | 89,088 | 8,192 |
  | 262,144 | 32,768 | 209,715 | 8,192 |

  The Work AI engine's own defaults keep 65,536 tokens of headroom and let one reply take 32,768, so on a 32K
  window it never condensed anything: the history grew until the model server cut the prompt
  (Ollama does that silently) and the agent lost its task. Now, before each step, the Work AI engine condenses the
  oldest steps into a checkpoint summary once the request passes the threshold, keeping the newest
  20 % word for word. Before that, every tool result longer than a quarter of the window in
  characters (8,192 on 32K, up to 65,536) is cut to its start and end, which often frees enough room
  without a summary. The timeline shows "Older steps were summarized…" each time; opening it shows
  the summary the agent goes on from.
  Like Claude Code's CLAUDE.md, the agent keeps a **notes file**, `.task/notes.md`: the names and
  shapes its files must agree on (each module's functions and properties exactly as spelled,
  element ids, data formats), decisions, what is left. It is read back first after every condensing
  (up to 4 % of the window, 3,000 tokens at most) and in the history of a restarted task. The live
  runs showed why: games broke because one file called `wasJustPressed` what another defined as
  `justPressed`, and condensing had erased the memory of the name. A model won't reliably keep such
  a file (Nemotron never wrote one in a 24-condensing run), so the part that matters is automatic:
  after every condensing and restart the runtime scans the task's code files (`.js`, `.ts`, `.py`;
  not vendor, scratch or minified ones) and gives back what each defines, with parameters:
  `src/input.js: RR.Input, RR.Input.justPressed(code), instance {keys, mousePos}`. It is a light
  scan, not a parser (it can miss a name, never invent one), newest files first, 5 % of the window
  (2,000 tokens at most): about 450 to 1,200 tokens for a whole game.
  Then, as Claude Code does, the files the agent read or changed most recently go back in as they
  are on disk now (at most 5, each up to 3 % of the window and all together 6 %, capped at 5,000 and
  25,000 tokens; a bigger file by name only), with its plan, so it doesn't read them all again. The
  note lists them.
  The task page shows a context meter while the task runs ("Context 62% · 20.3K of 32.8K"): the
  latest request's size, from the model server's own count.
  **What's in every request** (measured on a 32K model with the full library): tool definitions about
  5,450 tokens (34 tools), the system prompt about 1,600, the skill list about 2,800 (71 skills).
  The skill list is the part that scales: on a window where it would take more than 3 %, only the
  skills that match the request are listed (words few skills use count most; the organization's own
  skills always), so on 32K it is about 950 tokens. From 128K up every skill is listed. As a safety net, the model gateway answers a request bigger than the
  window with an overflow error in the words the Work AI engine recognizes (it then condenses and retries), and
  lowers a reply limit that would run past the window. If the window still can't be freed, the
  task starts over in a fresh runtime from the work so far (the request, history sized to the
  window, the plan, the files), at most twice per message; the timeline says so, and only then does
  the task fail, with a plain "no longer fits" message. A reply that broke down into `<unk>` tokens
  (Nemotron once sent 163,869 characters of them) is asked for again and, if it stays that way,
  reaches the runtime as an empty reply; `<unk>` is never shown or kept.
  The agent is told its window size and how to work within it: plan first with `todo_write`, get a
  small version working end to end, save each file as soon as it's written, write long files in
  parts, keep command output short, never print or search minified or vendor files, don't install
  tools nobody asked for, hand self-contained pieces to the `subagent` tool, check that a name one
  file uses is really defined in the other (after condensing it can't trust its memory), and try a
  program before calling it done (in the browser for pages, apps and games; otherwise run it, or at
  least `node --check` each script).
- **Long requests.** A message longer than 15 % of the window (about 19,000 characters on a 32K
  model) is saved as `.task/request-<n>.md` in the working folder (hidden from the Files tab; in a
  Code workspace it's added to `.git/info/exclude`). The agent gets where it is and its first 1,500
  characters, reads the whole file, and reads sections again after older steps are condensed. The
  timeline keeps the whole message.
- **The timeline** is the Work AI engine's session events normalized into `work_event` rows (`user`, `assistant`,
  `tool_call`, `tool_result`, `approval`, `plan`, `status`, `context`) with a per-task sequence number. The
  browser replays from a sequence number over SSE, so reconnecting never loses or repeats steps.
- **Warm and cold follow-ups.** A finished task keeps its runtime for `idleMinutes`. After that (or
  after Stop or a server restart) a new runtime starts and receives the earlier conversation (at
  most half its window; long requests as pointers to their saved files), the plan as it was left,
  and the files now in the folder with their sizes. The Work AI engine's SDK protocol has no way to reopen a stored
  session (D26).
- **Queue.** Tasks beyond a person's concurrency limit wait as `queued` and start in order.
  Unfinished tasks are marked failed after a server restart ("send a message to continue").
- **Schedules** are checked every 30 seconds. A due schedule is claimed by moving its next run
  forward in one conditional update, so it runs once even with several API instances.

### Searching the record after condensing

Condensing keeps a long job inside the model's window, but a summary loses the exact line: a command's output, a path,
a number, an error, a sentence the person said. The whole record is still stored (`work_event`; tool output up to
20,000 characters), so the agent can search it instead of guessing: `task_recall` takes words that must all appear
(`"Traceback camera"`), optionally `kind` (`user`, `assistant`, `tool_call`, `tool_result`), `since_minutes` /
`before_minutes`, and returns the newest matches oldest first, verbatim, each with its number, time (and how long ago)
and what it was (`tool result (bash), exit code 1`); `seq` reads one entry whole, in parts when long. It reaches only the
task's own record, and its own searches are not among the matches. After every condensing the agent is also told where it
was: the last eight steps, one line each (`#41 bash: python3 make.py`), with the pointer to this tool. Super AI has the
same tool (Claude Code condenses by itself, so it is told in its brief). Kortix and lossless-memory both landed here
independently: don't summarize away the exact lines, keep them searchable by time and words
(`apps/api/src/services/work-recall.ts`).

## The agent's tools

Every task gets these (tested one by one and in chains in `apps/api/src/tools.test.ts`):

| Tools | What for |
|---|---|
| `bash` | Commands in the task folder (Python, Node, LibreOffice, pandoc, git…). A slow command moves to the background after its timeout. |
| `read`, `write`, `edit`, `glob`, `grep` | Files in the task folder. |
| `read_image` | Look at an image or screenshot (models that see images; others are told plainly). |
| `todo_write` | The plan in the progress panel. |
| `web_search`, `web_fetch` | Private web search through Aatmiq's SearXNG; read a public page or PDF ([Reading web pages](#reading-web-pages)). |
| `browser_open`, `browser_click`, `browser_type`, `browser_select`, `browser_back`, `browser_read`, `browser_screenshot` | A real browser for pages that need JavaScript, clicks or forms ([Browser](#browser)). |
| `documents_search`, `documents_read`, `documents_save` | The organization's documents in Aatmiq ([Documents](#documents)). |
| `task_recall` | Search this task's own full record, word for word (what it ran and printed, what was said), by words and time; or read one entry whole. For an exact line from steps that were condensed ([Searching the record](#searching-the-record-after-condensing)). |
| `skill` | Load a skill (organization, personal or library) and follow it. |
| `subagent`, `subagent_fork`, `list_agents`, `send_message`, `interrupt_agent` | Helpers for parts of a job, in the foreground or background; the task ends when the agent and every working helper are done. |
| `job_list`, `job_output`, `job_kill` | Background commands and helpers. |
| `mcp__<app>__<tool>` | Connected apps (admins add them; some need each person to connect). |

## Security model

What protects what, and the limits:

| Layer | Protects | Notes |
|---|---|---|
| **Own Unix user per task** (D25) | Tasks can't read other tasks' folders, uploaded documents, or the API's environment | Needs the API to run as root (the Docker image does). Task folders are `0700`, the work root `0755` (the Work AI engine reads every parent folder of its home when storing an image; listing it shows only task IDs), document storage `0700`. Uids come from a database sequence (100000+). |
| **Command sandbox** | Commands can only *change* the task folder (and a private `/tmp`) | The Work AI engine's Landlock/bubblewrap runner, `workspace-write`. Fails closed: if the kernel offers neither, commands error. `WORK_SANDBOX=off` turns it off on such hosts; the per-task user still applies. |
| **Clean environment** | No database URL, app secret or provider keys reach the runtime | The runtime gets PATH, HOME, its task token and a few locale settings only. |
| **Per-task token** | Internal endpoints (models, approvals, search) only answer a running task | Random 256-bit token, valid while the runtime lives. |
| **Approvals** | A person decides on risky steps | Fails closed: no answer, an error or a stopped task count as *no*. The Work AI engine's own approval policy is pinned to *ask* (D28). Requests expire after 24 hours. |
| **Quotas and license** | Spending stays within allowances | Checked on every model call, so a long task stops when the allowance runs out. |
| **Container per task** (container mode; the team setup's default) | Network, CPU, memory and processes; the rest of the API container | See *Container mode* below. The per-task user and token still apply; the container replaces the command sandbox. |
| **User firewall** (API image) | Private networks: the database, Valkey, model servers, the office network, cloud metadata | The image's entrypoint refuses private addresses to Unix users from id 100000 (tasks in process mode, IDEs); this machine and the public internet stay open. Needs `NET_ADMIN`; `USER_ALLOWED_NETWORKS` makes exceptions ([10-team-server.md](10-team-server.md#security)). |

Limits, to know when deploying:

- **Network**: in process mode, commands can reach the public internet directly; the API image's
  user firewall refuses private addresses (without it, for example outside Docker, they reach
  whatever the API can). "Ask before network use" is an approval rule, not a firewall. Container
  mode cuts tasks off from everything but Aatmiq and, if allowed, the public internet through
  Aatmiq's proxy.
- **Reads**: a task can read world-readable system files (the OS, the app's code). Secrets are not
  world-readable.
- **Resources**: per-task CPU, memory and process limits only in container mode; otherwise only the
  API container's own.
- **Certificates**: the deployment's proxy settings pass to tasks as they are; certificate bundle
  variables (`SSL_CERT_FILE`, `REQUESTS_CA_BUNDLE`, `NODE_EXTRA_CA_CERTS`, `PIP_CERT`,
  `CURL_CA_BUNDLE`) only in a form the task's user can read: a file it can't read (under `/root`, say)
  is copied into the task's own home and the variable names the copy, and a folder (`SSL_CERT_DIR`)
  it can't read is left out, so tools fall back to the system's certificates instead of failing every
  download. Aatmiq Code's IDE gets the same treatment. Task containers get none of them (the egress
  proxy doesn't inspect TLS).
- **Connectors**: the agent runtime never holds connector credentials. Its MCP traffic goes to
  Aatmiq's proxy (`/api/internal/work/mcp/:name`, per-task token), which adds the person's own OAuth
  token (refreshing it) or the shared headers and forwards the request. OAuth connectors are only
  given to tasks of people who connected them.

### Browser

`browser_open`, `browser_click`, `browser_type`, `browser_select`, `browser_back`, `browser_read`,
`browser_screenshot`, `browser_press`, `browser_click_at` and `browser_eval`, registered by the Aatmiq plugin when the browser is on. Each call goes
to `/api/internal/work/browser` with the task token; the browser belongs to the API, never to the
agent.

- **One headless Chromium per task**, run as the task's own Unix user (through `setpriv`), with its
  profile in the task's runtime folder (cookies last for the task) and closed when the task stops or
  after 10 idle minutes. Chromium's own sandbox is off (containers lack user namespaces); the Unix
  user and the egress proxy are the boundary.
- **Pages as text**: the page's text with numbered elements (`[4] button "Sign in"`, `[5] textbox
  "Email" (value: …)`), which the agent uses to click and type. `browser_read` pages through long
  pages; `browser_screenshot` saves a PNG under `screenshots/` (the agent can look at it with
  `read_image` when the model sees images). Downloads land in `downloads/`.
- **Network**: every request goes through an egress proxy in the API that refuses loopback, private,
  link-local (cloud metadata), CGNAT and reserved addresses, including names that resolve to them
  (any private answer refuses), unless the host is listed under *Internal sites it may open*. The
  proxy connects to the address it checked, so DNS rebinding can't swap it. Behind a corporate
  proxy (`HTTPS_PROXY`) public sites go through it; allowed internal hosts are reached directly.
  Only `http`/`https` pages open, and the task's own files (next point).
- **Trying what it built**: `browser_open` with a path in the working folder (`game/index.html`, or
  a `file://` address inside it) opens the page under `http://task.local/…`, served from the task
  folder by the API itself (nothing goes on the network). Only files inside the folder are served,
  every link followed (a symlink out of it is "not found"), 20 MB at most each. Every page view
  lists the page's script errors (uncaught exceptions and console errors), so a script that uses a
  name no file defines shows up at once. On those pages only, `browser_press` presses a key (held up
  to 5 s, like a player holding the gas) and `browser_click_at` clicks at a point (a canvas has no
  numbered elements); elsewhere they're refused, since they could submit a form unasked. For a
  model that can't see screenshots, a canvas isn't blank: the page view lists the text drawn on the
  canvas in its latest frames with where it is (`START at 640,330`, ready for `browser_click_at`),
  and `browser_eval` evaluates an expression in the page (`RR.Game.currentScene.name`) and returns
  its value as JSON, within 5 s, 4,000 characters at most. The agent is told to try a web page, app
  or game this way before calling it done.
- **Approvals**: reading never asks. A click or Enter that would submit a form is held until the
  agent repeats it with `confirm_submit: true`, which asks the person under *before risky actions*;
  under *before every change* every page action asks; *never* asks nothing. Not held: a form on one
  of the task's own pages whose data stays there (an app it built, saving in the page, or posting to
  another of its pages), since nothing leaves. A live run of an expense tracker had asked 15 times,
  once per click on its own "Add" button. A form that posts to an outside address is held as on any
  website (the check reads the form's action, or the button's `formaction`).
- The Docker image includes Chromium (about 1 GB more). Elsewhere, set `BROWSER_PATH`; without a
  browser the setting is greyed out and the tools aren't offered.

### Reading web pages

`web_fetch` is Aatmiq's (the Work AI engine's own is switched off): the runtime asks `/api/internal/work/fetch`
with the task token and Aatmiq reads the page (`fetchPage` in `apps/api/src/services/web-search.ts`).

- **Main text**: scripts, styles, navigation (also `role="navigation"`), language pickers, headers,
  footers, sidebars and forms are dropped; `<main>` (when it holds at least 30% of the page's
  text), the article that holds the page or the block with the most text is kept, with headings
  (`## …`), lists and tables as rows (`a | b | c`). A header holding the page's title, and a form
  wrapping the whole page, are read.
- **In parts**: 20,000 characters at a time, each ending at a line break; the result says which
  characters it holds and the `offset` to continue from. Up to 300,000 characters of a page are
  read (the result says when a page is longer); a page read in the last 10 minutes isn't
  downloaded again.
- **PDFs**: their text (datasheets, standards, application notes) without OCR, up to 10 MB and 60
  pages; a scanned PDF says it has no text. JSON, XML, CSV and Markdown are read as text.
- **PDFs longer than 60 pages** (or with more text than is read) say so: "This PDF has 150 pages
  and only pages 1–60 could be read", so the agent doesn't take a missing figure as absent.
- **Checks**: public addresses only (every address a name resolves to, the connection made to the
  checked one, each of up to 3 redirects checked again), 1.5 MB per page, 30 seconds. A task in a
  container without internet gets none here either. A page that can't be read is a failed step
  that says why.
- **Internal sites and the corporate proxy**, as for the browser's egress proxy: hosts listed under
  *Internal sites it may open* are read although they're internal, connecting to them directly.
  Behind a corporate proxy (`HTTPS_PROXY`, else `HTTP_PROXY`) public pages are read through it:
  `https` through a `CONNECT` tunnel to the checked address (TLS still checks the page's name),
  `http` by its whole URL; a public name the local DNS can't find is left to the proxy to resolve.

### Documents

`documents_search`, `documents_read` and `documents_save` give the agent the same documents a person
sees in Chat: their own, the ones shared with the workspace, and the sources of projects they can
open. Each call goes to `/api/internal/work/documents…` with the task token, and Aatmiq answers as
the task's person, so a colleague's private document never reaches the agent, by search or by id.

- **Search** uses keyword and meaning search (embeddings, [10-team-server.md](10-team-server.md#documents-and-embeddings))
  over the whole library, best passages first, each with its document, page, Confirmed /
  Assumption / TBD label and `document_id`. Embedding tokens are metered under `work`.
- **Read** gives a whole document in parts of 12,000 characters (`offset` continues), with page
  markers.
- **Save** puts a file from the task folder (or the Code workspace) into the person's private
  documents, where it's read, indexed and searchable like an upload (up to 25 MB; PDF, Word, Excel,
  text, Markdown, CSV, code and images). It's audited as an upload from the task. It asks first only
  under *before every change*.

### Container mode

With `WORK_ISOLATION=container` (P2.1, D32) each Work AI task's runtime runs in **its own Docker
container**, started by the API through the Docker socket (`packages/harness/src/work-engine/container.ts`,
a launcher like the process one: `docker run -i` carries the same JSON-RPC over stdio).

- **Files**: only the task's own folder is mounted, read-write, at the same path (a sub-path of the
  `files` volume, or a bind mount when task folders are on the host's disk). The system is
  read-only, `/tmp` is a private 1 GB tmpfs, and the image's data folder is an empty root-owned
  tmpfs, so the task folder is the only place it can keep files.
- **User and privileges**: the task's own uid (as in process mode), every capability dropped,
  `no-new-privileges`, `--init`.
- **Limits**: CPUs and memory from Admin → Work AI → Containers (memory without extra swap), 1024
  processes. Running out of memory affects only that task.
- **Network**: tasks join `aatmiq_tasks`, an internal Docker network on which the only other
  member is the API (as `aatmiq-api`): no internet, no database, no other services. With
  *Internet: public internet, through Aatmiq*, `HTTPS_PROXY`/`HTTP_PROXY` point at the API's
  egress proxy (port 3128, the browser's; see *Browser*): public addresses only, plus the internal
  sites listed under Browser. The proxy knows the task by a password derived from its token
  (commands see that, never the token), so a task set to *none*, or anything else on the network,
  is refused even if it sets the proxy by hand.
- **Secrets**: the task token reaches the container through the docker CLI's environment, never
  its command line, so it doesn't show in a process list.
- **Clean-up**: stopping a task, or its runtime going idle, removes the container (`--rm`, and
  `docker rm -f` if the CLI dies); on start the API removes containers left from before a restart
  (label `aatmiq.task`).
- **What stays as before**: the browser runs in the API (as the task's user, through the same
  proxy); Aatmiq Code's agent works in the person's IDE workspace (process mode).

Turning it on with Compose:

```bash
docker compose -f deploy/docker-compose.yml -f deploy/docker-compose.containers.yml --env-file deploy/.env up -d --build
```

`deploy/docker-compose.containers.yml` sets the variables below, gives the API the Docker socket
and creates the `aatmiq_tasks` network. Task containers start from the API's own image (`aatmiq-api`,
or `AATMIQ_API_IMAGE` if you tag it differently), so nothing else needs building.

**The Docker socket is root on the host.** Whoever controls the API process can start any
container. Where that matters, run Docker rootless, or put a socket proxy in front that only
allows creating, inspecting and removing containers labelled `aatmiq.task` from this image. Tasks
themselves never see the socket.

Known limits: task containers share one network, so a server one task starts could be reached by
another task's commands (it can't reach anything else); the egress proxy only covers HTTP(S) and
whatever honours `HTTPS_PROXY` (other protocols get no network at all).

## Running it

**Docker** (deploy/docker-compose.yml): the API image includes the agent runtime and common tools
(bash, git, curl, jq, Python 3 with numpy, scipy, pandas, openpyxl, matplotlib, python-docx,
python-pptx, reportlab, pypdf, lxml and PyYAML). Task folders live in the
`/data/work` volume. For private web search:

```bash
docker compose -f deploy/docker-compose.yml --env-file deploy/.env --profile search up -d
# then Admin → Work AI → SearXNG URL: http://searxng:8080 → Test → Save
```

| Variable | Default | Meaning |
|---|---|---|
| `WORK_DIR` | `/data/work` (`.data/work` in dev) | Task folders |
| `WORK_SANDBOX` | `on` | `off` only where the kernel has neither Landlock (Linux 5.13+) nor usable bubblewrap |
| `WORK_ISOLATION` | `auto` | `auto`: per-task Unix user when running as root. `container`: a container per task (above). `off`: tasks run as the API's user (development only) |
| `WORK_CONTROL_URL` | `http://127.0.0.1:<port>/api/internal/work` | How the runtime reaches the API. Container mode: required, as task containers reach it (`http://aatmiq-api:4000/api/internal/work`) |
| `WORK_CONTAINER_IMAGE` | — | Container mode: the image tasks start from (the API image) |
| `WORK_CONTAINER_NETWORK` | `aatmiq_tasks` | Container mode: the internal network tasks join |
| `WORK_CONTAINER_VOLUME`, `WORK_CONTAINER_VOLUME_ROOT` | —, `/data` | Container mode: the Docker volume holding `WORK_DIR` and where it's mounted in the API container (task folders are mounted from it by sub-path). Empty: task folders are bind-mounted at the same path, for when `WORK_DIR` is a host folder |
| `EGRESS_PORT` | `3128` in container mode | Port of the egress proxy that task containers use |
| `DOCKER_CLI` | `docker` | The Docker CLI (the image includes one); `DOCKER_HOST` is passed on for a socket proxy |
| `AATMIQ_WORK_ENGINE_CLI` | `/opt/work-engine/…/bin.js` in the image | The agent runtime's CLI. The image installs the Work AI engine at `/opt/work-engine` from `deploy/work-engine/package-lock.json` (npm, so its plugins' peer packages are included); in development it comes from `packages/harness`' dev dependency. Keep both versions in step. |

**Development**: `pnpm dev` runs tasks as your own user unless you run the API as root. The fake model
in `tests/e2e/fake-llm.mjs` has an agent mode (`run: …`, `write path: …`, `search: …`,
`use <tool> {json}`, and `demo: …` for a multi-step job with a plan) plus a fake SearXNG
(`/searx`) and MCP server (`/mcp`).

## API

People (cookie session):

| Method | Path | |
|---|---|---|
| GET | `/api/work/info?workspaceId=` | What's on (web search, approval mode, limits) |
| GET/POST | `/api/work/tasks` | List (`workspaceId`, `q`; Code tasks too, with `codeWorkspaceId` and `codeWorkspaceName`) / start `{workspaceId, prompt, modelId?, projectId?, start?}` (`modelId: "auto"`: Auto picks; the task gets `routing`). `start: false` creates the task so files can be added first |
| GET/PATCH/DELETE | `/api/work/tasks/:id` | Task + timeline (`code: {id, name}` for a Code task) / rename, pin / delete (folder too; a Code task's workspace stays) |
| GET | `/api/work/tasks/:id/stream?after=` | SSE: `event` (stored), `delta` (live text), `files`, `ready` |
| POST | `/api/work/tasks/:id/messages` | Follow-up `{prompt}` |
| POST | `/api/work/tasks/:id/cancel` | Stop |
| GET/POST | `/api/work/tasks/:id/files` | List (`scratch/` last; a Code task: its workspace's files) / upload (multipart; not into a Code workspace) |
| GET | `/api/work/tasks/:id/files/content?path=&download=1` | Preview or download (HTML/SVG served as text) |
| GET | `/api/work/approvals` · POST `/api/work/approvals/:id` | Pending approvals · `{decision: approve\|reject}` (audited) |
| GET/POST/PATCH/DELETE | `/api/work/skills[/:id]` | Skills (org skills need `org.work.manage`) |
| GET/POST/PATCH/DELETE | `/api/work/schedules[/:id]` · POST `/:id/run` · GET `/preview` | Schedules |

Admins (`org.work.manage`): `GET/PUT /api/admin/work`, `POST /api/admin/work/test-search`,
`GET/POST/PATCH/DELETE /api/admin/connectors[/:id]`, `POST /api/admin/connectors/:id/test`,
`GET /api/admin/connectors/catalog`.

People: `GET /api/connectors`, `POST /api/connectors/:id/connect` → `{url}`,
`DELETE /api/connectors/:id/connection`, `GET /api/connectors/oauth/callback`; public
`GET /api/connectors/oauth/client.json` (client metadata document).

Runtime only (task token): `/api/internal/work/llm/v1/chat/completions`, `/approvals`,
`/approvals/:id?wait=`, `/search`, `/fetch` (`{url, offset?}`: a page's main text, in parts),
`/browser`, `/documents/search`, `/documents/:id?offset=`, `/documents/save`, `/mcp/:name` (MCP proxy).

## Tests

- `packages/harness`: the real Work AI engine against a fake control server (commands, approvals,
  rejection keeps files, confinement, per-task user, web search, `web_fetch` in parts, browser and
  documents tools and their approvals; calls with a missing label, one query as text, a garbled
  argument name or a stray last line still run; a command that exits non-zero is a failed step with
  its exit code, a call that couldn't run is "not run"; certificate commands that need approval;
  certificate variables only in a form the task's user can read; what the agent is told).
- `apps/api/src/web-search.test.ts`: page reading: main text of a page full of menus with a spec
  table, long pages in parts, PDFs, and every address check (private addresses, redirects, names).
- `apps/api/src/tools.test.ts`: every tool the agent has, alone and in the chains people use, on
  the real runtime: files (write → read → edit → grep → glob → bash), plan and shell, web search and
  fetch (private addresses refused), documents (search → read → write → save, then searchable; only
  what the person may open; long documents in parts; mistakes as plain answers; asking first under
  *before every change*), a Word report and a spreadsheet made with the library skill and saved,
  project sources and follow-ups, the browser (open → click → read → back → choose → submit with
  approval → screenshot → read_image), a connected app with approval, skills, foreground,
  forked and background helpers (an interrupted one no longer keeps the task open), and background
  commands.
- `apps/api/src/browser.test.ts`: real Chromium against a local site (page views, held form
  submissions, JavaScript pages, long pages, downloads, screenshots, the private-network rules, the
  corporate proxy, running as the task's user from a deep folder).
- `apps/api/src/work.test.ts`: the whole flow through the API with the real runtime: metering,
  follow-ups, approvals, SSE, restart from history, web pages read for the agent, exit codes and
  "not run", `scratch/` listed last, Code tasks (listed, marked, their workspace's files read only),
  skills, MCP connector with approval, schedules,
  project tasks (instructions, files, sharing, saving results, connector choice, project schedules),
  isolation, cancel.
- `tests/load/run-team.sh`: 25 people at once for 5 minutes (chat, agent tasks, pages, 5 open
  editors): latency, task waits, errors and memory ([10-team-server.md](10-team-server.md#capacity)).
- `tests/e2e/run-containers.sh`: container mode on the Compose stack: the task's user, limits and
  folder from inside its container, a read-only system, the network (an allowed internal host through
  the proxy, the database refused, nothing direct, *none* refused even by hand), new limits for the
  next task, and clean-up on stop and after an API restart.
- `tests/e2e/run-work.sh`: 33 browser checks (task timeline, plan, files, the notification, approvals, exit codes, "not run" and line breaks in answers, search, the
  agent's browser on an internal site before and after the admin allows it, uploads, stop and
  continue, isolation, skills, schedules, connectors, project tasks with a colleague reading a shared
  one, light theme, phone layout).
  `API_IMAGE=<tag>` runs the same checks against the API's Docker image.
