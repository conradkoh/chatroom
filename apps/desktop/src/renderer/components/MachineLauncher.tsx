import type { DaemonStatusSnapshot } from '@workspace/shared/domain/daemon-lifecycle';
import { ArrowUpRight, Server } from 'lucide-react';

import { DaemonStatusSurface } from './DaemonStatusSurface';
import type { DaemonActionKind, DaemonSurfaceActions } from '../../shared/daemon-contract';
import { SHELL_COPY } from '../../shared/shell-contract';

type Props = {
  daemon: DaemonStatusSnapshot;
  daemonAction: DaemonActionKind | null;
  daemonActions: DaemonSurfaceActions;
  onOpenDaemonUi: () => void;
};

export function MachineLauncher({ daemon, daemonAction, daemonActions, onOpenDaemonUi }: Props) {
  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-xl px-4 py-6">
        <div className="mb-4 border-b-2 border-chatroom-border pb-3">
          <h1 className="text-sm font-bold uppercase tracking-wider text-chatroom-text-primary">
            {SHELL_COPY.launcherTitle}
          </h1>
          <p className="mt-1 text-xs text-chatroom-text-muted">{SHELL_COPY.launcherDescription}</p>
        </div>
        <DaemonStatusSurface
          snapshot={daemon}
          daemonAction={daemonAction}
          actions={daemonActions}
        />
        <button
          type="button"
          onClick={onOpenDaemonUi}
          className="group mt-4 flex min-h-[88px] w-full cursor-pointer items-center gap-3 rounded-none border-2 border-chatroom-border bg-chatroom-bg-secondary p-4 text-left outline-none transition-colors hover:border-chatroom-border-strong hover:bg-chatroom-bg-hover focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Server className="size-5 shrink-0 text-chatroom-text-muted" aria-hidden="true" />
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-xs font-bold uppercase tracking-wider text-chatroom-text-primary">
              {SHELL_COPY.daemonEntryTitle}
            </span>
            <span className="truncate font-mono text-xs text-chatroom-text-muted">
              {daemon.daemonUrl}
            </span>
            <span className="text-xs text-chatroom-text-secondary">
              {SHELL_COPY.daemonEntryDescription}
            </span>
          </span>
          <ArrowUpRight className="size-4 shrink-0 text-chatroom-text-muted" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
