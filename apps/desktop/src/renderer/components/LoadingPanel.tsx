import { Loader2 } from 'lucide-react';

export function LoadingPanel({ label, targetUrl }: { label: string; targetUrl: string }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        aria-label={label}
        className="flex w-full max-w-md flex-col items-center gap-3 border border-chatroom-border bg-chatroom-bg-secondary p-6 text-center"
      >
        <Loader2
          className="size-8 shrink-0 animate-spin text-chatroom-status-info motion-reduce:animate-none"
          aria-hidden="true"
        />
        <p className="text-sm font-medium text-chatroom-text-primary">{label}…</p>
        <p className="max-w-full break-all font-mono text-xs text-chatroom-text-muted">
          {targetUrl}
        </p>
      </div>
    </div>
  );
}
