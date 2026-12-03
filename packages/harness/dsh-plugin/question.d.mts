export const NO_ANSWER: string;
export function questionOf(a: unknown): { question: string; header?: string; multiple: boolean; options: { label: string }[] };
export function questionTools(defineTool: (def: unknown) => unknown, call: (path: string, init?: RequestInit) => Promise<any>, opts?: { review?: boolean }): unknown[];
