import { body, route } from "@/server/http";
import { publicSettings, settingsUpdateSchema, updateSettings } from "@/server/settings";

export const GET = route(() => publicSettings());

export const PUT = route(async (req) => updateSettings(await body(req, settingsUpdateSchema)));
