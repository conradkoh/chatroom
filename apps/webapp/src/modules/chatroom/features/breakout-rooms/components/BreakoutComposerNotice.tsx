'use client';

// Nothing imports this package until UI-2 composes it (see the breakout rooms UI-1 brief).
// fallow-ignore-file unused-file

import { AlertTriangle, Info, type LucideIcon } from 'lucide-react';

import { cannotSendCopy, type BreakoutCannotSendReason } from '../lib/breakoutCopy';

const TONE: Record<'info' | 'warning', { className: string; Icon: LucideIcon }> = {
  info: { className: 'text-chatroom-text-secondary', Icon: Info },
  warning: { className: 'text-chatroom-status-warning', Icon: AlertTriangle },
};

export interface BreakoutComposerNoticeProps {
  reason: BreakoutCannotSendReason;
  /** The room's machine; the context does not carry it. Falls back to "This machine". */
  machineName?: string | null;
}

/**
 * Replaces `MessageInput` in a room that cannot accept messages. The conversation above it
 * stays readable; `role="status"` because this explains a state, not a failure.
 */
export function BreakoutComposerNotice({
  reason,
  machineName = null,
}: BreakoutComposerNoticeProps) {
  const tone = reason === 'machine_offline' ? TONE.warning : TONE.info;
  const Icon = tone.Icon;

  return (
    <div
      data-testid="breakout-composer-notice"
      data-reason={reason}
      role="status"
      className={`flex items-start gap-2 border-t-2 border-chatroom-border px-3 py-3 text-xs ${tone.className}`}
    >
      <Icon size={14} aria-hidden className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1">{cannotSendCopy(reason, machineName)}</p>
    </div>
  );
}
