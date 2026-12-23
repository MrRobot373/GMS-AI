/**
 * Connector catalog: official remote MCP servers people commonly connect, with how each signs in.
 * Admins add one in Admin → Work AI → Connectors; for `oauth` entries each person then connects
 * their own account (Work AI → Connections).
 *
 *  - oauth + client "dynamic": nothing to set up; Aatmiq registers itself with the service.
 *  - oauth + client "admin":   the admin creates an OAuth app at the service and enters its id/secret.
 *  - token:                    the admin enters a shared API key or token.
 *  - none:                     an open server.
 *
 * Each entry's logo comes from scripts/brand-icons.mjs (add the new id there and re-run it).
 */

export type ConnectorAuth = "none" | "token" | "oauth";

export interface CatalogConnector {
  id: string;
  name: string;
  category: CatalogCategory;
  description: string;
  url: string;
  /** Set when the address differs per customer (a self-hosted service): the admin may change the URL. */
  urlHint?: string;
  auth: ConnectorAuth;
  /** For oauth: register automatically, or the admin brings an OAuth app. */
  client?: "dynamic" | "admin";
  /** Scopes to request (space-separated). Empty: let the server decide. */
  scopes?: string;
  /** For token auth: the header to send and how its value is built from the token. */
  tokenHeader?: { name: string; prefix: string; label: string };
  /** What the admin has to do first, in plain words. */
  setup?: string;
  docsUrl?: string;
  /** Default approval rule (comma-separated globs over tool names; `!glob` never asks). */
  approveTools?: string;
}

export type CatalogCategory = "Files & docs" | "Design" | "Chat & meetings" | "Projects & tasks" | "CRM & support" | "Developer" | "Data";

export const CATALOG_CATEGORIES: CatalogCategory[] = [
  "Files & docs",
  "Design",
  "Chat & meetings",
  "Projects & tasks",
  "CRM & support",
  "Developer",
  "Data",
];

/** Tool-name prefixes that only read. Under the default rule these run without asking. */
export const READ_TOOL_PREFIXES = ["get", "list", "search", "read", "fetch", "find", "query", "describe", "view", "lookup", "retrieve", "show", "check"];

/** Approval presets for connector tools. */
export const APPROVAL_PRESETS = {
  /** Ask before every tool call. */
  all: "*",
  /** Ask before anything that changes something; reading tools run freely. */
  changes: ["*", ...READ_TOOL_PREFIXES.flatMap((p) => [`!${p}_*`, `!${p}`])].join(","),
  /** Never ask (open, read-only servers). */
  none: "",
} as const;

const GOOGLE_SETUP =
  "In Google Cloud: enable the product's API and its MCP API (for example drive.googleapis.com and drivemcp.googleapis.com), configure the OAuth consent screen (choose “Internal” if everyone is in your Google Workspace: then Google needs no app verification), then create an OAuth client of type “Web application” with the redirect URI shown here. One client works for all Google connectors.";
const GOOGLE_DOCS = "https://developers.google.com/workspace/guides/configure-mcp-servers";

export const CONNECTOR_CATALOG: CatalogConnector[] = [

  /* Files & docs */
  {
    id: "google-drive",
    name: "Google Drive",
    category: "Files & docs",
    description: "Find and read files in Drive, and create new ones.",
    url: "https://drivemcp.googleapis.com/mcp/v1",
    auth: "oauth",
    client: "admin",
    scopes: "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file",
    setup: GOOGLE_SETUP,
    docsUrl: GOOGLE_DOCS,
  },
  {
    id: "google-docs",
    name: "Google Docs",
    category: "Files & docs",
    description: "Read and write Google Docs.",
    url: "https://docsmcp.googleapis.com/mcp/v1",
    auth: "oauth",
    client: "admin",
    scopes:
      "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/documents.readonly https://www.googleapis.com/auth/documents",
    setup: GOOGLE_SETUP,
    docsUrl: GOOGLE_DOCS,
  },
  {
    id: "google-sheets",
    name: "Google Sheets",
    category: "Files & docs",
    description: "Read and update spreadsheets.",
    url: "https://sheetsmcp.googleapis.com/mcp/v1",
    auth: "oauth",
    client: "admin",
    scopes:
      "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/spreadsheets.readonly https://www.googleapis.com/auth/spreadsheets",
    setup: GOOGLE_SETUP,
    docsUrl: GOOGLE_DOCS,
  },
  {
    id: "google-slides",
    name: "Google Slides",
    category: "Files & docs",
    description: "Read and build presentations.",
    url: "https://slidesmcp.googleapis.com/mcp/v1",
    auth: "oauth",
    client: "admin",
    scopes:
      "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/presentations.readonly https://www.googleapis.com/auth/presentations",
    setup: GOOGLE_SETUP,
    docsUrl: GOOGLE_DOCS,
  },

  /* Design */
  {
    id: "canva",
    name: "Canva",
    category: "Design",
    description: "Find, create and export Canva designs, and use brand templates.",
    url: "https://mcp.canva.com/mcp",
    auth: "oauth",
    client: "dynamic",
    docsUrl: "https://www.canva.dev/docs/mcp",
  },
  { id: "figma", name: "Figma", category: "Design", description: "Read Figma files, frames and design tokens.", url: "https://mcp.figma.com/mcp", auth: "oauth", client: "dynamic" },

  /* Chat & meetings */
  {
    id: "slack",
    name: "Slack",
    category: "Chat & meetings",
    description: "Search messages and channels, read threads and post messages.",
    url: "https://mcp.slack.com/mcp",
    auth: "oauth",
    client: "admin",
    scopes: "search:read channels:history channels:read groups:history groups:read im:history mpim:history users:read chat:write",
    setup: "Create a Slack app (api.slack.com/apps), add the redirect URI shown here under OAuth & Permissions, and enable it for MCP. Then enter its client ID and secret.",
    docsUrl: "https://docs.slack.dev/ai/mcp-server",
  },
  {
    id: "zoom",
    name: "Zoom",
    category: "Chat & meetings",
    description: "Meetings, recordings and summaries.",
    url: "https://mcp.zoom.us/mcp/zoom/streamable",
    auth: "oauth",
    client: "admin",
    setup: "In the Zoom App Marketplace, create a general OAuth app with the redirect URI shown here, then enter its client ID and secret.",
  },

  /* Projects & tasks */
  { id: "linear", name: "Linear", category: "Projects & tasks", description: "Issues, projects and cycles.", url: "https://mcp.linear.app/mcp", auth: "oauth", client: "dynamic" },
  {
    id: "atlassian",
    name: "Jira & Confluence",
    category: "Projects & tasks",
    description: "Jira issues and Confluence pages (Atlassian Cloud).",
    url: "https://mcp.atlassian.com/v1/mcp",
    auth: "oauth",
    client: "dynamic",
  },
  {
    id: "asana",
    name: "Asana",
    category: "Projects & tasks",
    description: "Tasks, projects and portfolios.",
    url: "https://mcp.asana.com/v2/mcp",
    auth: "oauth",
    client: "admin",
    setup: "In the Asana developer console, create an app with the redirect URI shown here, then enter its client ID and secret.",
    docsUrl: "https://developers.asana.com/docs/using-asanas-mcp-server",
  },
  { id: "monday", name: "monday.com", category: "Projects & tasks", description: "Boards, items and updates.", url: "https://mcp.monday.com/mcp", auth: "oauth", client: "dynamic" },

  /* CRM & support */
  {
    id: "hubspot",
    name: "HubSpot",
    category: "CRM & support",
    description: "Contacts, companies, deals and tickets.",
    url: "https://mcp.hubspot.com",
    auth: "oauth",
    client: "admin",
    setup: "In HubSpot, create an MCP auth app (Development → MCP Auth Apps) with the redirect URI shown here, then enter its client ID and secret.",
    docsUrl: "https://developers.hubspot.com/mcp",
  },

  /* Developer */
  {
    id: "github",
    name: "GitHub",
    category: "Developer",
    description: "Repositories, issues, pull requests and Actions.",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "oauth",
    client: "admin",
    scopes: "repo read:org read:user",
    setup: "In GitHub (Settings → Developer settings → OAuth Apps), create an OAuth app with the redirect URI shown here as its callback URL, then enter its client ID and a client secret.",
    docsUrl: "https://github.com/github/github-mcp-server",
  },
  {
    id: "github-token",
    name: "GitHub (shared token)",
    category: "Developer",
    description: "GitHub with one fine-grained token for the whole organization.",
    url: "https://api.githubcopilot.com/mcp/",
    auth: "token",
    tokenHeader: { name: "Authorization", prefix: "Bearer ", label: "Personal access token" },
    setup: "Create a fine-grained personal access token with access to the repositories the agent may use.",
    docsUrl: "https://github.com/github/github-mcp-server",
  },
  {
    id: "gitlab",
    name: "GitLab",
    category: "Developer",
    description: "Projects, issues, merge requests, pipelines and code, on GitLab.com or your own GitLab.",
    url: "https://gitlab.com/api/v4/mcp",
    urlHint: "For your own GitLab (18.6 or later), use https://<your GitLab>/api/v4/mcp.",
    auth: "oauth",
    client: "dynamic",
    scopes: "mcp",
    setup: "A GitLab admin allows MCP access first: on GitLab.com for the top-level group (Settings → General → Permissions), on your own GitLab for the instance (Admin → Settings → General → Visibility and access controls).",
    docsUrl: "https://docs.gitlab.com/user/model_context_protocol/mcp_server/",
  },
  { id: "vercel", name: "Vercel", category: "Developer", description: "Projects, deployments and logs.", url: "https://mcp.vercel.com/", auth: "oauth", client: "dynamic" },
  { id: "netlify", name: "Netlify", category: "Developer", description: "Sites, deploys and forms.", url: "https://netlify-mcp.netlify.app/mcp", auth: "oauth", client: "dynamic" },
  { id: "cloudflare", name: "Cloudflare Workers", category: "Developer", description: "Workers, KV, R2 and D1.", url: "https://bindings.mcp.cloudflare.com/mcp", auth: "oauth", client: "dynamic" },

  /* Data */
  { id: "supabase", name: "Supabase", category: "Data", description: "Projects, tables, SQL and edge functions.", url: "https://mcp.supabase.com/mcp", auth: "oauth", client: "dynamic" },
];

export function catalogEntry(id: string | null | undefined): CatalogConnector | undefined {
  return id ? CONNECTOR_CATALOG.find((c) => c.id === id) : undefined;
}
