import { Activity } from 'lucide-react';
import type { ReactNode } from 'react';

export function DaemonHeader({ status }: { status: ReactNode }) {
  return (
    <header className="flex items-center justify-between gap-3 border-b border-chatroom-border px-4 py-3 sm:px-6 sm:py-4">
      <div className="flex min-w-0 items-center gap-3">
        <Activity className="size-5 shrink-0 text-chatroom-text-muted" aria-hidden />
        <h1 className="truncate text-sm font-semibold uppercase tracking-widest">
          Chatroom Daemon
        </h1>
      </div>
      {status}
    </header>
  );
}
