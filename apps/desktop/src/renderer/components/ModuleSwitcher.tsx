import { MessagesSquare, Monitor, type LucideIcon } from 'lucide-react';

import type { ModuleId } from '../../shared/shell-contract';

import { cn } from '@/lib/utils';

const MODULES: readonly { id: ModuleId; label: string; icon: LucideIcon }[] = [
  { id: 'chatroom', label: 'chatroom', icon: MessagesSquare },
  { id: 'machine', label: 'machine', icon: Monitor },
];

type Props = { activeModule: ModuleId; onSelect: (module: ModuleId) => void };

export function ModuleSwitcher({ activeModule, onSelect }: Props) {
  return (
    <nav
      aria-label="Modules"
      className="flex shrink-0 items-stretch border-2 border-chatroom-border bg-chatroom-bg-primary"
    >
      {MODULES.map(({ id, label, icon: Icon }) => {
        const active = activeModule === id;
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            onClick={() => onSelect(id)}
            className={cn(
              'inline-flex h-8 w-[120px] shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-none px-2.5 text-xs font-bold uppercase tracking-wider outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 min-[1120px]:w-[136px]',
              active
                ? 'bg-chatroom-accent text-chatroom-text-on-accent'
                : 'bg-transparent text-chatroom-text-muted hover:bg-chatroom-bg-hover hover:text-chatroom-text-primary'
            )}
          >
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            {label}
          </button>
        );
      })}
    </nav>
  );
}
