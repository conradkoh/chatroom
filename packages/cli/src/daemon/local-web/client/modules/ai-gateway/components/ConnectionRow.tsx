import { AlertCircle, KeyRound, Loader2, Pencil, ShieldCheck, Trash2 } from 'lucide-react';

import type { ConnectionStatusView, ConnectionView, KeyCheckEntryView } from '../schemas';
import { ConnectionKeyCheckResult } from './ConnectionKeyCheckResult';
import { ConnectionStatusBadge } from './ConnectionStatusBadge';

import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';

export type ConnectionRowError =
  { kind: 'toggle'; message: string; desiredEnabled: boolean } | { kind: 'check'; message: string };

type Props = {
  connection: ConnectionView;
  status: ConnectionStatusView | undefined;
  pending: boolean;
  checking: boolean;
  keyCheck: KeyCheckEntryView | undefined;
  error: ConnectionRowError | undefined;
  onToggle: (enabled: boolean) => void;
  onRetryToggle: (enabled: boolean) => void;
  onCheckKey: () => void;
  onRetryCheck: () => void;
  onRename: () => void;
  onReplaceKey: () => void;
  onDelete: () => void;
};

export function ConnectionRow({
  connection,
  status,
  pending,
  checking,
  keyCheck,
  error,
  onToggle,
  onRetryToggle,
  onCheckKey,
  onRetryCheck,
  onRename,
  onReplaceKey,
  onDelete,
}: Props) {
  const isChecking = checking || keyCheck?.status === 'checking';
  const showResult = !isChecking && !(error?.kind === 'check') && keyCheck !== undefined;

  return (
    <div className="flex flex-col gap-2 border border-chatroom-border bg-chatroom-bg-primary p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p
            className="line-clamp-2 break-words text-sm font-medium [overflow-wrap:anywhere]"
            title={connection.label}
          >
            {connection.label}
          </p>
          <p className="mt-1 font-mono text-xs text-chatroom-text-muted">{connection.maskedKey}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className="w-14 text-right text-xs text-chatroom-text-muted">
            {pending ? 'Saving…' : connection.enabled ? 'Enabled' : 'Disabled'}
          </span>
          <Switch
            checked={connection.enabled}
            disabled={pending}
            aria-label={`Enable connection ${connection.label}`}
            onCheckedChange={(checked) => onToggle(checked)}
          />
        </div>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <ConnectionStatusBadge status={status} />
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onCheckKey}
            disabled={pending || isChecking}
            aria-label={
              isChecking
                ? `Checking key for ${connection.label}`
                : `Check key for ${connection.label}`
            }
            aria-busy={isChecking || undefined}
          >
            {isChecking ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="size-3.5" aria-hidden="true" />
            )}
            {isChecking ? 'Checking…' : 'Check key'}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onRename} disabled={pending}>
            <Pencil className="size-3.5" aria-hidden="true" />
            Rename
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onReplaceKey} disabled={pending}>
            <KeyRound className="size-3.5" aria-hidden="true" />
            Replace key
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={onDelete}
            disabled={pending}
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            Delete
          </Button>
        </div>
      </div>
      {isChecking ? (
        <p className="sr-only" role="status" aria-live="polite">
          Checking key for {connection.label}…
        </p>
      ) : null}
      {showResult && keyCheck ? <ConnectionKeyCheckResult check={keyCheck} /> : null}
      {error ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border border-chatroom-status-error/40 bg-chatroom-status-error/10 px-2 py-1.5 text-xs text-chatroom-status-error"
        >
          <span className="flex min-w-0 items-start gap-1">
            <AlertCircle className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
            <span className="line-clamp-2 break-words">{error.message}</span>
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              error.kind === 'toggle' ? onRetryToggle(error.desiredEnabled) : onRetryCheck()
            }
          >
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}
