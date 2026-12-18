/**
 * Storage limits (docs/24-storage.md): what a person and a project use, and Admin → Storage (the limits, who and
 * which projects use the most, the largest files).
 */
import { eq, organization, project, user } from "@aatmiq/db";
import { storageLimitSchema, storageSettingsSchema } from "@aatmiq/shared";
import type { FastifyInstance } from "fastify";
import { audit, parse, requireOrgCap, requireUser, type AppContext } from "../context";
import { notFound } from "../errors";
import { requireProjectMember } from "../services/projects";
import { getStorageSettings, personUse, projectUse, storageOverview } from "../services/storage-usage";

export async function storageRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db } = ctx;

  /** The signed-in person's own space. */
  app.get("/api/storage", async (req) => {
    const u = await requireUser(ctx, req);
    return personUse(ctx, u.id);
  });

  /** A project's space (anyone who can open the project). */
  app.get<{ Params: { id: string } }>("/api/projects/:id/storage", async (req) => {
    const u = await requireUser(ctx, req);
    await requireProjectMember(ctx, u, req.params.id);
    return projectUse(ctx, req.params.id);
  });

  app.get("/api/admin/storage", async (req) => {
    const u = await requireUser(ctx, req);
    requireOrgCap(u, "org.budgets.manage");
    return storageOverview(ctx);
  });

  /** The defaults: each person's space, each project's space, the organization's total (MB; null: no limit). */
  app.put("/api/admin/storage", async (req) => {
    const u = await requireUser(ctx, req);
    requireOrgCap(u, "org.budgets.manage");
    const body = parse(storageSettingsSchema, req.body);
    const next = { ...(await getStorageSettings(db)), ...body };
    await db.update(organization).set({ storageSettings: next, updatedAt: new Date() });
    await audit(ctx, { actor: u, action: "storage.settings_changed", meta: body });
    return next;
  });

  /** One person's own limit (null: the default). */
  app.put<{ Params: { id: string } }>("/api/admin/storage/users/:id", async (req) => {
    const u = await requireUser(ctx, req);
    requireOrgCap(u, "org.budgets.manage");
    const { limitMb } = parse(storageLimitSchema, req.body);
    const [row] = await db.update(user).set({ storageLimitMb: limitMb }).where(eq(user.id, req.params.id)).returning({ id: user.id });
    if (!row) throw notFound("Person not found");
    await audit(ctx, { actor: u, action: "storage.user_limit_set", targetType: "user", targetId: row.id, meta: { limitMb } });
    return { ok: true };
  });

  /** One project's own limit (null: the default). */
  app.put<{ Params: { id: string } }>("/api/admin/storage/projects/:id", async (req) => {
    const u = await requireUser(ctx, req);
    requireOrgCap(u, "org.budgets.manage");
    const { limitMb } = parse(storageLimitSchema, req.body);
    const [row] = await db.update(project).set({ storageLimitMb: limitMb }).where(eq(project.id, req.params.id)).returning({ id: project.id, workspaceId: project.workspaceId });
    if (!row) throw notFound("Project not found");
    await audit(ctx, { actor: u, action: "storage.project_limit_set", workspaceId: row.workspaceId, targetType: "project", targetId: row.id, meta: { limitMb } });
    return { ok: true };
  });
}
