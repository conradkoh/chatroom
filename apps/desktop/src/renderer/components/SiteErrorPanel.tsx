import type { DaemonStatusSnapshot } from '@workspace/shared/domain/daemon-lifecycle';
import { AlertCircle, RefreshCw, Settings } from 'lucide-react';

import { DaemonStatusSurface } from './DaemonStatusSurface';
import { Button } from './ui/button';
import type { DaemonActionKind, DaemonSurfaceActions } from '../../shared/daemon-contract';
import { isDaemonReachable } from '../../shared/daemon-status';
import { SHELL_COPY } from '../../shared/shell-contract';
import type { ModuleId, ModuleLoadError } from '../../shared/shell-contract';

type Props = {
  variant: ModuleId;
  targetUrl: string;
  error: ModuleLoadError | null;
  daemon: DaemonStatusSnapshot;
  daemonAction: DaemonActionKind | null;
  daemonActions: DaemonSurfaceActions;
  onRetry: () => void;
  onOpenSettings: () => void;
};

export function SiteErrorPanel({
  variant,
  targetUrl,
  error,
  daemon,
  daemonAction,
  daemonActions,
  onRetry,
  onOpenSettings,
}: Props) {
  const title =
    variant === 'chatroom'
      ? SHELL_COPY.chatroomErrorTitle
      : isDaemonReachable(daemon)
        ? SHELL_COPY.daemon.viewNotLoadedTitle
        : SHELL_COPY.daemonErrorTitle;
  return (
    <div className="flex h-full justify-center overflow-y-auto p-6">
      <div
        role="alert"
        className="my-auto flex w-full max-w-lg flex-col items-center gap-3 border border-chatroom-status-error/30 bg-chatroom-bg-secondary p-6 text-center sm:p-8"
      >
        <AlertCircle className="size-8 shrink-0 text-chatroom-status-error" aria-hidden="true" />
        <h1 className="text-sm font-medium text-chatroom-status-error sm:text-base">{title}</h1>
        <div className="w-full border border-chatroom-border bg-chatroom-bg-tertiary p-3 text-left">
          <div className="text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
            {SHELL_COPY.targetUrlLabel}
          </div>
          <p className="mt-1 break-all font-mono text-xs text-chatroom-text-secondary">
            {targetUrl}
          </p>
        </div>
        {error && (
          <p className="font-mono text-[10px] text-chatroom-text-muted">
            {error.description} ({error.code})
          </p>
        )}
        {variant === 'machine' && (
          <DaemonStatusSurface
            snapshot={daemon}
            daemonAction={daemonAction}
            actions={daemonActions}
            terminalGuidance={SHELL_COPY.daemonGuidance}
          />
        )}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onRetry}>
            <RefreshCw className="size-4" aria-hidden="true" />
            {SHELL_COPY.retry}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onOpenSettings}>
            <Settings className="size-4" aria-hidden="true" />
            {SHELL_COPY.openSettings}
          </Button>
        </div>
      </div>
    </div>
  );
}
