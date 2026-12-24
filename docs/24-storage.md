# Storage limits

How much each person, each project and the whole organization may keep, as in ChatGPT: files stay until someone
deletes them, and over a limit new uploads are refused with how much is used. Nothing already kept is deleted.

## The limits

| Space | Default | What counts |
|---|---|---|
| **Each person** | 2 GB | Their Documents (files not in a project), their chats' folders (Python in chat), their Work AI tasks outside projects |
| **Each project** | 5 GB | Its sources (uploaded, pasted, saved answers, files saved from a task) and its Work AI tasks |
| **Whole organization** | no limit | Everything together, for example the server's disk or the plan bought |

An admin (Admin → **Storage**, capability `org.budgets.manage`) changes the defaults and can give one person or one
project its own limit; an empty box means no limit, and an own limit cleared goes back to the default. Limits are
kept in MB: `organization.storage_settings`, `user.storage_limit_mb`, `project.storage_limit_mb` (migration 0043).

A file counts once, where it lives: a file uploaded into a project counts against the project, even though a person
uploaded it. A library file linked to a project still counts against its owner. Every version of a file counts until
it is deleted. A project's own shared server folder (Working in a folder) is the organization's disk and isn't counted.

Pictures from the web in lessons and answers ([15-gem-ai.md](15-gem-ai.md#pictures)) count against nobody: they are kept
once for everyone, usually 30 to 150 KB each, and removed when nothing shows them.

## What is refused

Over a limit (the project's when the upload goes into a project, otherwise the person's; and the organization's when
it has one), these answer `413 storage_full` with a message such as *Your space is full: 1.9 GB of 2 GB used. Delete
files you no longer need, or ask your admin for more space.*

- uploading to Documents, and attaching a file in chat (it goes to Documents);
- uploading a project source, adding a pasted note or saved answer, saving a task's file to the project;
- uploading a file to a chat's folder or a Work AI task;
- a Work AI task saving a file to the person's Documents;
- starting a new Work AI task.

What a running task or Python writes in its own folder isn't stopped midway: the space it takes shows at the next
measurement and stops the next upload or task. Work AI's own per-person cap (Admin → Work AI, off by default) still
applies on top.

## Clearing what can be downloaded again

A software task's packages often take far more space than its code (one website: 1.7 GB, of which 64 files were its own).
Once a task has ended and is no longer kept ready (Admin → Work AI → *Keep a finished task ready*), the server clears from
its private folder what can be made again, within about 10 minutes:

- `node_modules` and build caches (`.next`, `.nuxt`, `.turbo`…) with a `package.json` beside them;
- a Python environment (`.venv`) with its list of packages (`requirements.txt`, `pyproject.toml`) beside it;
- tools' caches (`__pycache__`, npm's download cache, the task browser's caches; its sign-ins stay) and the helper
  packages an engine installs for itself;
- the task's copies of its project's files (`project/`), which are copied again whenever the task starts. A copy goes only
  when it is byte for byte a file the project still has: one the task changed, or whose original is gone, stays.

The code, the results, `dist` and `build` stay, and so do pinned tasks, people's own folders and Code workspaces. A
follow-up installs the packages again when it needs them. The automatic pass covers tasks that ended in the last two days;
**Clear older tasks now** (Admin → Work AI → Limits) does all of them once. The switch beside it turns the pass off.
Code: `clearRebuildable` in `services/work-storage.ts`, `clearEndedTasks` in `services/work.ts`.

## Who is told

- **The person** (and a project's owner, for the project) gets a notification at 80% and again when the space is full.
- **Admins** see it in Admin → Health → *Storage* from 90%, with the same alerts as other problems: in the app, by email
  when it's set up, and a daily reminder while it lasts.

## Measuring

Files in Documents and projects count by their size in the database, so they are current at once. Chat and Work AI
folders count by what is on disk. Walking them can take minutes (a task's folder can hold a whole software project),
so the server measures them in the background, every half hour and again after an upload into one (an ended task's folder
only once, until the task changes); a deleted task
stops counting at once. Until the first measurement after a restart, folders count as empty, and Admin → Storage says
so. Code: `apps/api/src/services/storage-usage.ts`, routes in `apps/api/src/routes/storage.ts`, tests in
`apps/api/src/storage-limits.test.ts`.

## Where people see it

- **Documents → My documents**: *Your space*, a bar with how much is used of the limit.
- **Project settings**: *Project space*.
- **Admin → Storage**: the organization's total, the limits, people and projects by use (documents, chat files, Work
  AI), each with its own limit, and the 20 largest files with their owner and project.

The bar turns amber from 80% (*Almost full*) and red when full (*new uploads are refused until files are deleted*).

## API

`GET /api/storage` (the person's own); `GET /api/projects/:id/storage` (members); `GET|PUT /api/admin/storage`
(`{personMb, projectMb, orgMb}`, null for no limit, at least 10); `PUT /api/admin/storage/users/:id` and
`PUT /api/admin/storage/projects/:id` (`{limitMb}`, null for the default). Changes are in the audit log
(`storage.settings_changed`, `storage.user_limit_set`, `storage.project_limit_set`).
