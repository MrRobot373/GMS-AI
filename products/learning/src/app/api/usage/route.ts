import { route } from "@/server/http";
import { usageTotals } from "@/server/queries";

export const GET = route(() => ({ byKind: usageTotals() }));
