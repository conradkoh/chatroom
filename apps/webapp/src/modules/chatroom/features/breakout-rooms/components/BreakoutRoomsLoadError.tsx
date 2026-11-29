'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file code-duplication

import { AlertTriangle } from 'lucide-react';

/**
 * ErrorBoundary fallback for a failed breakout list query. It deliberately mirrors
 * `MachinesLoadError` (same alert box, same retry) so a failed load looks the same across the
 * product; the clone is intentional.
 */
export function BreakoutRoomsLoadError() {
  return (
    <div
      data-testid="breakout-rooms-load-error"
      role="alert"
      className="m-3 border border-chatroom-status-error/40 bg-chatroom-status-error/10 p-6"
    >
      <div className="flex items-start gap-3">
        <AlertTriangle size={20} className="shrink-0 text-chatroom-status-error" />
        <div className="space-y-3">
          <div>
            <p className="text-sm font-bold">Could not load breakout rooms</p>
            <p className="text-xs text-chatroom-text-muted">Check your connection and try again.</p>
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="bg-chatroom-accent px-4 py-2 text-xs font-bold uppercase tracking-wide text-chatroom-bg-primary hover:bg-chatroom-text-secondary"
          >
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}
