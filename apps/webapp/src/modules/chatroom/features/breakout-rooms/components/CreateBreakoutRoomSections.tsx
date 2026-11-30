'use client';

import { BreakoutAvailabilityNotice } from './BreakoutAvailabilityNotice';
import type { BreakoutAvailability, BreakoutCredentialLine } from '../lib/breakoutCopy';

/** The deploy seed: the parent backlog item the room is created from. */
export function BreakoutSeedSection({ title }: { title: string | undefined }) {
  if (!title) return null;
  return (
    <div className="space-y-1" data-testid="create-breakout-room-seed">
      <span className="block text-[10px] font-bold uppercase tracking-wider text-chatroom-text-muted">
        Backlog item
      </span>
      <p className="border border-chatroom-border bg-chatroom-bg-tertiary/40 px-2 py-1.5 text-xs text-chatroom-text-primary">
        {title}
      </p>
      <p className="text-[10px] text-chatroom-text-muted">
        This item&apos;s content becomes the room&apos;s first message.
      </p>
    </div>
  );
}

/** The providers whose credential the machine stores, when any. */
export function BreakoutCredentialSection({ lines }: { lines: BreakoutCredentialLine[] }) {
  if (lines.length === 0) return null;
  return (
    <div className="space-y-1">
      {lines.map(({ provider, text }) => (
        <p key={provider} className="text-[10px] text-chatroom-text-muted">
          {text}
        </p>
      ))}
    </div>
  );
}

export function BreakoutAvailabilitySection({
  availability,
  onOpenWorkspaceSettings,
}: {
  availability: BreakoutAvailability | undefined;
  onOpenWorkspaceSettings: (() => void) | undefined;
}) {
  if (!availability) return null;
  return (
    <BreakoutAvailabilityNotice
      availability={availability}
      variant="dialog"
      onOpenWorkspaceSettings={onOpenWorkspaceSettings}
    />
  );
}

export function BreakoutSubmitErrorSection({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      data-testid="create-breakout-room-error"
      className="text-xs text-chatroom-status-error"
    >
      {message}
    </p>
  );
}

export function BreakoutCreateReasonSection({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return (
    <p
      id="create-reason"
      role="status"
      data-testid="create-breakout-room-reason"
      className="text-xs text-chatroom-status-warning"
    >
      {reason}
    </p>
  );
}
