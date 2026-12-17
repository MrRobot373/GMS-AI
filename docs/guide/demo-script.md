# The 10-minute demo

For whoever shows Aatmiq to a prospective customer. It follows one story, an engineering team's
working day, and ends in the admin console, where the buyer's IT people want to look.

## Before the demo

- **A clean demo server**, not the development or test one. Its own owner account, a made-up
  organization name, and no test accounts or test data in the lists.
- **Branding set to the customer** (Admin → Settings): their product name (for example "GMS AI"),
  logo and colour. Every screen then shows their name, which is the point of the demo.
- **Sample material** in a project called "Inverter design": two or three public datasheets or
  application notes, and a short requirements note. Nothing confidential, nothing from another
  customer.
- **One finished course** in Learning, and one finished Work AI task, so nothing has to wait.
- **Models running**, checked an hour before (Admin → Health shows all green).
- Never show `.data/demo-plan.html` or any page with a password, key or `.env` value on screen.

## The walkthrough

| Minute | Show | Say |
|---|---|---|
| 0–1 | The sign-in page and the home page, in their name and colours | "This runs on your own servers. Your prompts and files never leave them." |
| 1–3 | **Chat** inside the project: ask a question the datasheets answer, then click a citation | "Every answer says where it came from, down to the page." |
| 3–4 | Ask a calculation (for example a buck converter duty cycle) | "Calculations go to tested calculators, not to the model's memory." |
| 4–6 | **Work AI**: open the finished task, its steps and its files. Start a small one that deletes a file and show the approval card | "It does the work and hands back files. Anything risky waits for a person." |
| 6–7 | **Learning**: open the finished course, one lesson and its check questions | "Courses are built from your sources and the web, for your people's level." |
| 7–8 | Switch the language to Hindi for a moment | "Every screen and email is in English or Hindi." |
| 8–10 | **Admin**: Users and sign-in (single sign-on, two-step), budgets per team, the audit log, Health | "Your IT team keeps control: who can sign in, what each team may spend, and a record of everything." |

## Questions buyers usually ask

| Question | Short answer, then the document |
|---|---|
| Is our data safe? Who can see it? | It stays on their servers, and the vendor gets only seat and token counts. [Security overview](security-overview.md) |
| What hardware do we need? | [Sizing](sizing.md) |
| Which models can we use? | Any Ollama, vLLM or OpenAI-compatible server. [Models](../02-models.md) |
| How do we install and update it? | Docker images and one script. [Admin guide](admin-guide.md#installing), [releases](../13-releases.md) |
| How is it licensed and priced? | Per installation and seat. [Pricing](../pricing-and-business.md), [EULA](../../legal/EULA.md) once a lawyer has reviewed it |
| Can staff get or delete their data? | Yes, from Settings, or by an admin. [Personal data](../12-personal-data.md) |

## After the demo

Send the security overview and the sizing guide the same day, and offer a trial on their own
hardware with their own documents.
