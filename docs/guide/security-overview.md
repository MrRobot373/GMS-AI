# Security overview

For an organization's IT and security team reviewing Aatmiq before buying it. Each point links to
the document with the details. Where something isn't in place yet, this page says so.

## Where the data is

| Question | Answer |
|---|---|
| Where does Aatmiq run? | On the organization's own servers, or a cloud account the organization controls. It is installed from Docker images ([admin guide](admin-guide.md#installing), [sizing](sizing.md)). |
| Where do chats, files and tasks live? | In the organization's own PostgreSQL database and file storage, on that server. Nothing is stored with the vendor. |
| Which AI models see the data? | Only the model servers the admins connect: Ollama, vLLM or any OpenAI-compatible endpoint, usually on the same network ([models](../02-models.md)). Aatmiq sends nothing to other parties. |
| What does the vendor receive? | Only a licence check-in: the licence id, the number of active seats and token counts per section. Never chats, files, names or prompts ([licence server](../05-license-server.md)). Air-gapped installs can turn check-ins off. |
| Does it need the internet? | No. Web search and connectors to outside apps are optional, and admins switch them on. |

## Who can get in

| Control | In Aatmiq |
|---|---|
| Single sign-on | Google, Microsoft, any OpenID Connect or SAML 2.0 provider, with single logout where the provider has it. It can be required for everyone except the owner ([single sign-on](../04-single-sign-on.md)). |
| Two-step sign-in | Can be required for everyone, at once or after a grace period with reminders. |
| User provisioning | SCIM from Okta or Entra ID, or a read-only LDAP / Active Directory sync. Leavers are removed when the directory says so. |
| Guessing passwords | An account locks after 10 failed sign-ins, without locking anyone else out. |
| Roles | Organization owner and admins, workspace admins, members. Projects are private unless shared, and a member never sees another person's private chats. |
| Seats | Active people plus open invitations can't exceed the licence's seats. |

## How data is protected

| Area | In Aatmiq |
|---|---|
| Stored secrets | Model provider keys, connector tokens and email passwords are encrypted in the database with AES-256-GCM, using the server's `APP_SECRET` ([team server](../10-team-server.md#security)). |
| Passwords | Stored as hashes. Hashes, two-step secrets and session tokens are never shown or exported. |
| In transit | HTTPS through the bundled Caddy server (`docker-compose.https.yml`), or the organization's own proxy. |
| Separation between people | Chats, documents and projects are checked against the person's access on every request. Project memory only ever looks inside the same project, at the person's own chats and those shared to the project. |
| AI agents (Work AI) | Each task runs in its own container or as its own Unix user. It gets only its own folder, a read-only system and CPU and memory limits. It can't reach the database, the model servers or the office network, and internet access goes through a filtering proxy that refuses private addresses ([team server](../10-team-server.md#security)). |
| Risky agent actions | Deleting files, installing software, submitting web forms and similar steps wait for a person to approve them. Admins set when the agent asks ([Work AI](../06-work-ai.md)). |
| Prompt logging | Off by default. If an admin turns it on, the app asks them to confirm and shows a notice to everyone. |

## Records, retention and personal data

| Area | In Aatmiq |
|---|---|
| Audit log | Sign-ins, admin changes, downloads, data exports and erasures, with who and when (Admin → Audit log). |
| Retention | Admins choose how many days untouched chats are kept. Temporary chats are always deleted after a day. |
| A person's own data | They download everything about them as a ZIP. An admin can export it for them, or erase the person and their data, choosing who receives shared projects ([personal data](../12-personal-data.md)). |
| Backups | Scheduled database and file backups, the last 14 kept by default ([team server](../10-team-server.md#backups)). They contain everything, so keep them as safe as the server. |
| Law | Written for India's Digital Personal Data Protection Act, 2023 and the GDPR. A data processing addendum and a notice template for staff are in [legal/](../../legal/README.md). |

## Software supply chain

- Every open-source component and its licence is listed in [legal/THIRD-PARTY.md](../../legal/THIRD-PARTY.md) and [legal/third-party/npm-packages.md](../../legal/third-party/npm-packages.md). Each build checks the list is complete.
- Every change runs the automated tests: type checks, unit and API tests, the agent runtime and isolation tests, and the browser suites in English and Hindi with an accessibility check.

## Not in place yet

- **External penetration test.** Not done yet. Plan one before the first large customer, and share the summary.
- **Certifications (ISO 27001, SOC 2).** Aatmiq runs on the customer's own servers, so most controls are the customer's. The vendor's own processes are not certified yet.
- **Legal documents.** The EULA, privacy notice and DPA are drafts that a lawyer still has to review ([legal/README.md](../../legal/README.md)).

## Questions

Send security questions to `[SECURITY EMAIL]`. Report a vulnerability the same way. The team replies within `[RESPONSE TIME]`.
