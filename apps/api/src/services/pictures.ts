/**
 * Pictures from the web for a person: whether they're on here, and the models that choose and check them, metered and
 * charged to that person like any other call. The work itself is in web-images.ts.
 */
import type { AppContext } from "../context";
import type { WebImagesMode } from "@aatmiq/shared";
import { getGemSettings, webSearchDeps, workWebSearchDeps } from "./gem";
import { generateJson } from "./learning";
import { availableModels, providerConfig } from "./models";
import { pickModel, type Chosen } from "./router";
import type { AskJson, PictureDeps } from "./web-images";
import { webSearchReady } from "./web-search";

export type PicturePlace = "learning" | "chat" | "work";

const ASK_TIMEOUT_MS = 90_000;
/** Lessons don't wait for their pictures, so a slow model may take its time. */
const LESSON_ASK_TIMEOUT_MS = 3 * 60_000;
/** Room to reason first, for a model that does whatever it's asked: inkling used up 4,000 before its short answer. */
const ASK_TOKENS = 8_000;
/** Two pictures' worth of tokens and the text, for choosing a model whose window holds them. */
const LOOK_TOKENS = 4_000;

/**
 * Where pictures come from here, "off" when they aren't shown. Until an admin chooses, they follow web search: an
 * organization that keeps lessons or chat off the web doesn't start sending picture searches out because of an update.
 */
export async function pictureMode(ctx: AppContext, place: PicturePlace): Promise<WebImagesMode> {
  const g = await getGemSettings(ctx.db);
  if (place === "chat" && !g.chatWebSearch) return "off";
  if (g.webImages) return g.webImages;
  if (place === "learning" && !g.lessonCheck) return "off";
  return webSearchReady(await (place === "work" ? workWebSearchDeps(ctx) : webSearchDeps(ctx))) ? "web" : "off";
}

/**
 * The person's model that sees pictures: the fastest for looking through candidates (a lesson asks up to a few dozen
 * times), the strongest ("hard") for the last look; else any, and null when they have none.
 */
async function visionModel(ctx: AppContext, workspaceId: string, userId: string, difficulty: "easy" | "hard" = "easy"): Promise<Chosen | null> {
  const seeing = (await availableModels(ctx.db, workspaceId, "chat", userId)).filter((m) => m.vision);
  const m = pickModel(seeing, difficulty, LOOK_TOKENS) ?? seeing.find((x) => x.isDefault) ?? seeing[0];
  if (!m) return null;
  return { model: m, provider: await providerConfig(ctx.db, ctx.box, m.id), routing: null, thinking: m.thinkingSwitch ? false : undefined };
}

/** What findPicture needs for this person, or null when pictures are off here. */
export async function pictureDeps(ctx: AppContext, who: { workspaceId: string; userId: string; projectId?: string | null }, place: PicturePlace): Promise<PictureDeps | null> {
  const mode = await pictureMode(ctx, place);
  if (mode === "off") return null;
  const seeing = await visionModel(ctx, who.workspaceId, who.userId);
  // A lesson's pictures stay, and nobody waits for them: the last look and the caption are the strongest model's (28 Dec:
  // the fast one passed 11 of 43 that were wrong, or captioned them wrongly).
  const strongest = place === "learning" && seeing ? await visionModel(ctx, who.workspaceId, who.userId, "hard") : null;
  const ask =
    (model?: Chosen): AskJson =>
    async (messages, schema) =>
      (
        await generateJson(ctx, {
          ...who,
          section: place,
          messages,
          schema,
          text: "Choose a picture",
          maxTokens: ASK_TOKENS,
          contextTokens: LOOK_TOKENS,
          difficulty: "easy",
          timeoutMs: place === "learning" ? LESSON_ASK_TIMEOUT_MS : ASK_TIMEOUT_MS,
          ...(model ? { model } : {}),
        })
      ).value;
  return {
    db: ctx.db,
    storage: ctx.storage,
    search: await (place === "work" ? workWebSearchDeps(ctx) : webSearchDeps(ctx)),
    mode,
    look: seeing ? ask(seeing) : null,
    inspect: strongest ? ask(strongest) : null,
    read: ask(),
  };
}
