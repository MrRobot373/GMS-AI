"use client";

import { PRODUCT_NAME } from "@aatmiq/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { useSetLocale, useT } from "@/i18n";
import { ApiError, get, post } from "@/lib/api";
import { applyAccent, applyFavicon } from "@/lib/theme";
import type { Me } from "@/lib/types";

interface SessionValue {
  me: Me;
  workspaceId: string;
  workspace: Me["workspaces"][number] | undefined;
  setWorkspaceId: (id: string) => void;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

const WS_KEY = "aatmiq.workspace";

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error("useSession must be used inside <SessionGate>");
  return v;
}

/** Whether a section shows here: the license includes it and the person has it in this workspace (admins always do). */
export function useCanUse(section: "chat" | "work" | "code"): boolean {
  const { me, workspace } = useSession();
  return (me.license?.sections.includes(section) ?? true) && ((workspace?.sections ?? ["chat"]).includes(section) || me.isAdmin);
}

/** The sections admins can switch on and off: Code and Learning only where this server shows them. */
export function useSections<S extends string>(all: readonly S[]): S[] {
  const { me } = useSession();
  return all.filter((s) => (me.codeEnabled !== false || s !== "code") && (me.learningEnabled !== false || s !== "learning"));
}

/** A GEM AI module: switched on for the organization, and among the person's sections here (admins always). */
export function useCanUseModule(module: "learning" | "calculators" | "knowledge"): boolean {
  const { me, workspace } = useSession();
  return (me.gem?.modules[module] ?? true) && ((workspace?.sections ?? []).includes(module) || me.isAdmin);
}

export function useMe() {
  return useQuery({ queryKey: ["me"], queryFn: () => get<Me>("/api/me"), staleTime: 30_000 });
}

/** The organization's own name for the product (Admin → Settings → Product name), wherever the text speaks of it. */
export function useProductName(): string {
  const { data } = useMe();
  return data?.org.productName || PRODUCT_NAME;
}

/** Loads the signed-in user or redirects to /login. Provides the current workspace. */
export function SessionGate({ children, requireAdmin }: { children: ReactNode; requireAdmin?: "org" | "any" }) {
  const router = useRouter();
  const pathname = usePathname();
  const qc = useQueryClient();
  const { data: me, error } = useMe();
  const [workspaceId, setWs] = useState<string>("");

  useEffect(() => {
    if (error instanceof ApiError && error.status === 401) router.replace(`/login?next=${encodeURIComponent(pathname)}`);
  }, [error, router, pathname]);

  // The person's language, or the organization's.
  const setLocale = useSetLocale();
  const t = useT();
  const wanted = me ? (me.user.locale ?? me.org.defaultLocale ?? "en") : null;
  useEffect(() => {
    if (wanted && wanted !== t.locale) setLocale(wanted);
  }, [wanted, t.locale, setLocale]);

  useEffect(() => applyAccent(me?.org.accentColor), [me?.org.accentColor]);
  useEffect(() => applyFavicon(me?.org.logoUrl), [me?.org.logoUrl]);
  // The browser tab carries the organization's name for the product, not the vendor's.
  const productName = me?.org.productName;
  useEffect(() => {
    if (productName) document.title = productName;
  }, [productName, pathname]);

  const setupFirst = !!me?.user.twoFactorSetupRequired;
  useEffect(() => {
    if (setupFirst) router.replace("/two-step-setup");
  }, [setupFirst, router]);

  useEffect(() => {
    if (!me) return;
    let saved = "";
    try {
      saved = localStorage.getItem(WS_KEY) ?? "";
    } catch {}
    const valid = me.workspaces.find((w) => w.id === (workspaceId || saved));
    if (!valid && me.workspaces[0]) setWs(me.workspaces[0].id);
    else if (valid && valid.id !== workspaceId) setWs(valid.id);
  }, [me, workspaceId]);

  const setWorkspaceId = useCallback((id: string) => {
    setWs(id);
    try {
      localStorage.setItem(WS_KEY, id);
    } catch {}
  }, []);

  const signOut = useCallback(async () => {
    // After a SAML sign-in with single logout, the provider signs them out too (and sends them back).
    const r = await post<{ redirect: string | null }>("/api/auth/sso/logout").catch(() => null);
    if (!r) await post("/api/auth/sign-out").catch(() => {});
    qc.clear();
    if (r?.redirect) window.location.assign(r.redirect);
    else router.replace("/login");
  }, [qc, router]);

  const value = useMemo<SessionValue | null>(
    () =>
      me
        ? { me, workspaceId, workspace: me.workspaces.find((w) => w.id === workspaceId), setWorkspaceId, signOut }
        : null,
    [me, workspaceId, setWorkspaceId, signOut],
  );

  if (!value || setupFirst) {
    return (
      <div className="flex min-h-dvh items-center justify-center text-fg-subtle">
        {error && !(error instanceof ApiError && error.status === 401) ? (
          <p className="text-sm">{t("Couldn't reach the server. Retrying…")}</p>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }
  if (requireAdmin === "org" && !me!.isAdmin) {
    router.replace("/app");
    return null;
  }
  if (requireAdmin === "any" && !me!.isAdmin && !me!.isWorkspaceAdmin) {
    router.replace("/app");
    return null;
  }
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
