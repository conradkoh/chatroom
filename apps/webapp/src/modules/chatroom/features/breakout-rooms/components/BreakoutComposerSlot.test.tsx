import { render, screen } from '@testing-library/react';
import { BREAKOUT_SUPPORTED_HARNESSES } from '@workspace/backend/src/domain/entities/breakout-room';
import { describe, expect, it } from 'vitest';

import { BreakoutComposerSlot, breakoutComposerNoticeReason } from './BreakoutComposerSlot';
import type { BreakoutRoomContext } from '../lib/breakoutCopy';

function context(overrides: Partial<BreakoutRoomContext> = {}): BreakoutRoomContext {
  return {
    chatroomId: 'room-1' as never,
    parentChatroomId: 'parent-1' as never,
    parentName: 'Trio-parent',
    machineId: 'machine-1',
    machineName: 'laptop-m2',
    lifecycle: 'running',
    lifecycleUpdatedAt: 1,
    displayStatus: 'running',
    isReadOnly: false,
    canSend: true,
    supportedHarnesses: BREAKOUT_SUPPORTED_HARNESSES,
    ...overrides,
  };
}

function notSendable(
  reason: NonNullable<BreakoutRoomContext['cannotSendReason']>
): BreakoutRoomContext {
  return context({
    lifecycle: reason === 'retired' ? 'retired' : 'provisioning',
    displayStatus: reason === 'retired' ? 'retired' : 'starting',
    isReadOnly: reason === 'retired' || reason === 'parent_archived',
    canSend: false,
    cannotSendReason: reason,
  });
}

const REASONS = ['retired', 'parent_archived', 'machine_offline', 'starting'] as const;

function child() {
  return <div data-testid="composer-child">Type a message...</div>;
}

describe('BreakoutComposerSlot', () => {
  it.each(REASONS)('replaces the composer with the %s notice', (reason) => {
    render(<BreakoutComposerSlot context={notSendable(reason)}>{child()}</BreakoutComposerSlot>);

    const notice = screen.getByTestId('breakout-composer-notice');
    expect(notice).toHaveAttribute('data-reason', reason);
    expect(notice).toHaveAttribute('role', 'status');
    expect(screen.queryByTestId('composer-child')).toBeNull();
    if (reason === 'retired') {
      expect(screen.getByTestId('breakout-composer-notice')).toHaveTextContent(
        'This room is retired and read-only. Its history is kept.'
      );
    }
  });

  it('renders the children while the room can send', () => {
    render(<BreakoutComposerSlot context={context()}>{child()}</BreakoutComposerSlot>);

    expect(screen.getByTestId('composer-child')).toBeInTheDocument();
    expect(screen.queryByTestId('breakout-composer-notice')).toBeNull();
  });

  it('renders the children for a main chatroom (null context)', () => {
    render(<BreakoutComposerSlot context={null}>{child()}</BreakoutComposerSlot>);

    expect(screen.getByTestId('composer-child')).toBeInTheDocument();
    expect(screen.queryByTestId('breakout-composer-notice')).toBeNull();
  });

  it('renders the children while the context is loading (undefined)', () => {
    render(<BreakoutComposerSlot context={undefined}>{child()}</BreakoutComposerSlot>);

    expect(screen.getByTestId('composer-child')).toBeInTheDocument();
    expect(screen.queryByTestId('breakout-composer-notice')).toBeNull();
  });
});

describe('breakoutComposerNoticeReason', () => {
  it('returns null while the room can send', () => {
    expect(breakoutComposerNoticeReason(context())).toBeNull();
  });

  it('returns null for a main chatroom and while loading', () => {
    expect(breakoutComposerNoticeReason(null)).toBeNull();
    expect(breakoutComposerNoticeReason(undefined)).toBeNull();
  });

  it.each(REASONS)('returns %s for a room that cannot send', (reason) => {
    expect(breakoutComposerNoticeReason(notSendable(reason))).toBe(reason);
  });
});
