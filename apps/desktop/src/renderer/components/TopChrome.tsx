import { Settings } from 'lucide-react';

import { ModuleSwitcher } from './ModuleSwitcher';
import { Button } from './ui/button';
import type { ModuleId } from '../../shared/shell-contract';

import { cn } from '@/lib/utils';

type Props = {
  activeModule: ModuleId;
  settingsOpen: boolean;
  onSelectModule: (module: ModuleId) => void;
  onToggleSettings: () => void;
};

export function TopChrome({ activeModule, settingsOpen, onSelectModule, onToggleSettings }: Props) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b-2 border-chatroom-border bg-chatroom-bg-primary px-3">
      <ModuleSwitcher activeModule={activeModule} onSelect={onSelectModule} />
      <Button
        type="button"
        variant="ghost"
        size="sm"
        aria-label="Settings"
        aria-pressed={settingsOpen}
        title="Settings"
        onClick={onToggleSettings}
        className={cn(
          'h-8 w-8 shrink-0 px-0 min-[1120px]:w-auto min-[1120px]:px-3',
          settingsOpen && 'bg-chatroom-bg-hover text-chatroom-text-primary'
        )}
      >
        <Settings className="size-4" aria-hidden="true" />
        <span className="hidden text-xs font-bold uppercase tracking-wider min-[1120px]:inline">
          Settings
        </span>
      </Button>
    </header>
  );
}
