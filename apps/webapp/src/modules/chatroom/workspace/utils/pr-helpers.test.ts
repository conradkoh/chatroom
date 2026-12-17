import { describe, expect, it } from 'vitest';

import { prStateBadge } from './pr-helpers';

describe('prStateBadge', () => {
  it.each([
    ['MERGED', 'text-chatroom-status-purple', 'border-chatroom-status-purple/40'],
    ['CLOSED', 'text-chatroom-status-error', 'border-chatroom-status-error/40'],
    ['OPEN', 'text-chatroom-status-success', 'border-chatroom-status-success/40'],
  ] as const)('maps %s to chatroom status tokens', (state, textClass, borderClass) => {
    const badge = prStateBadge(state);
    expect(badge.cls).toContain(textClass);
    expect(badge.cls).toContain(borderClass);
  });

  it('uses muted text tokens for a draft', () => {
    expect(prStateBadge('OPEN', true).cls).toBe(
      'text-chatroom-text-muted border-chatroom-border'
    );
  });
});
