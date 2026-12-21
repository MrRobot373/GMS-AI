/**
 * Texts with values in them: t("{done} of {total} complete", { done, total }) and t.n(3, "{n} lesson", "{n} lessons").
 * English only; the one place a translation would plug in.
 */
type Vars = Record<string, string | number | null | undefined>;
const fill = (s: string, vars?: Vars) => (vars ? s.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? String(vars[k] ?? "") : all)) : s);

export interface T {
  (s: string, vars?: Vars): string;
  n(n: number, one: string, many: string, vars?: Vars): string;
  date(iso: string | Date, opts?: Intl.DateTimeFormatOptions): string;
}

const t = ((s: string, vars?: Vars) => fill(s, vars)) as T;
t.n = (n, one, many, vars) => fill(n === 1 ? one : many, { n, ...vars });
t.date = (iso, opts = { day: "numeric", month: "short", year: "numeric" }) => new Date(iso).toLocaleDateString("en-GB", opts);

export const useT = (): T => t;
export { t };
