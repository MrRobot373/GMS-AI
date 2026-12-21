"use client";

import { GraduationCap, Library, Moon, Settings2, Sun } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/components/ui/cn";
import { applyTheme, readTheme, type ThemePref } from "@/lib/theme";

/** The Learning AI mark: a graduation cap on the accent. */
export function Mark({ className }: { className?: string }) {
  return (
    <span className={cn("flex size-7 items-center justify-center rounded-lg bg-accent text-accent-fg", className)}>
      <GraduationCap className="size-4" />
    </span>
  );
}

function NavItem({ href, icon, children, active }: { href: string; icon: ReactNode; children: ReactNode; active: boolean }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn("flex h-8 items-center gap-2.5 rounded-md px-2.5 text-[13px] transition-colors [&>svg]:size-4", active ? "bg-surface-2 text-fg" : "text-fg-muted hover:bg-surface-2/60 hover:text-fg")}
    >
      {icon}
      {children}
    </Link>
  );
}

/** The app: a slim sidebar (your courses, Settings, light or dark) and the page. */
export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const [theme, setTheme] = useState<ThemePref>("dark");
  useEffect(() => setTheme(readTheme()), []);
  const flip = () => {
    const next = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  };
  return (
    <div className="flex h-dvh min-h-0 bg-bg text-fg">
      <aside data-print-hide className="hidden w-56 shrink-0 flex-col border-r border-border bg-bg-subtle md:flex">
        <Link href="/" className="flex h-12 items-center gap-2.5 px-3">
          <Mark />
          <span className="text-[14px] font-medium tracking-[-0.01em]">Learning AI</span>
        </Link>
        <nav className="space-y-px px-2 pt-2" aria-label="Main">
          <NavItem href="/" icon={<Library />} active={path === "/" || path.startsWith("/courses")}>
            Courses
          </NavItem>
          <NavItem href="/settings" icon={<Settings2 />} active={path.startsWith("/settings")}>
            Settings
          </NavItem>
        </nav>
        <div className="mt-auto p-2">
          <button onClick={flip} className="flex h-8 w-full items-center gap-2.5 rounded-md px-2.5 text-[13px] text-fg-muted transition-colors hover:bg-surface-2/60 hover:text-fg [&>svg]:size-4">
            {theme === "dark" ? <Sun /> : <Moon />} {theme === "dark" ? "Light mode" : "Dark mode"}
          </button>
          <p className="px-2.5 pt-2 text-[11px] leading-snug text-fg-subtle">Runs on your computer. Your keys and courses stay here.</p>
        </div>
      </aside>
      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* On small screens the sidebar is a bar on top. */}
        <div data-print-hide className="flex h-11 shrink-0 items-center gap-3 border-b border-border px-3 md:hidden">
          <Link href="/" className="flex items-center gap-2">
            <Mark className="size-6" />
            <span className="text-[13px] font-medium">Learning AI</span>
          </Link>
          <div className="ml-auto flex gap-1">
            <NavItem href="/" icon={<Library />} active={path === "/"}>
              Courses
            </NavItem>
            <NavItem href="/settings" icon={<Settings2 />} active={path.startsWith("/settings")}>
              Settings
            </NavItem>
          </div>
        </div>
        {children}
      </main>
    </div>
  );
}
