import type { LucideIcon } from 'lucide-react';
import type { MouseEvent, ReactNode } from 'react';

export function DaemonNav({ children }: { children: ReactNode }) {
  return (
    <nav
      aria-label="Apps"
      className="flex items-center gap-1 overflow-x-auto border-b border-chatroom-border px-4 py-2 sm:gap-1.5 sm:px-6"
    >
      <span className="sr-only shrink-0 text-[10px] font-semibold uppercase tracking-widest text-chatroom-text-muted sm:not-sr-only sm:mr-1">
        Apps
      </span>
      {children}
    </nav>
  );
}

export function NavTab({
  active = false,
  href,
  icon: Icon,
  title,
  ariaKeyshortcuts,
  children,
  onClick,
}: {
  active?: boolean;
  href: string;
  icon?: LucideIcon;
  title?: string | undefined;
  ariaKeyshortcuts?: string | undefined;
  children: ReactNode;
  onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const base =
    'inline-flex h-7 shrink-0 items-center gap-1.5 rounded-none px-2.5 text-xs font-medium uppercase tracking-wide outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 sm:px-3';
  return (
    <a
      href={href}
      title={title}
      aria-keyshortcuts={ariaKeyshortcuts}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      className={
        active
          ? `${base} bg-chatroom-bg-secondary text-chatroom-text-primary`
          : `${base} text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary`
      }
    >
      {Icon ? <Icon className="size-3.5 shrink-0" aria-hidden="true" /> : null}
      {children}
    </a>
  );
}
