import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/** The bar at the top of a page: an icon, its title, and the page's own actions. */
export function TopBar({ icon, title, actions, leading }: { icon?: ReactNode; title: ReactNode; actions?: ReactNode; leading?: ReactNode }) {
  return (
    <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
      {leading}
      <div className="flex min-w-0 flex-1 items-center gap-2 text-[13px]">
        {icon && <span className="shrink-0 text-fg-subtle [&>svg]:size-4">{icon}</span>}
        <div className="min-w-0 truncate text-fg">{title}</div>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </header>
  );
}

export function TopBarButton({ children, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-50 [&>svg]:size-3.5",
        className,
      )}
      {...props}
    >
      {children}
    </button>
  );
}

/** A link only when it's an http(s) address (links come from the search provider, never from a model). */
export function webHref(url: string | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}
