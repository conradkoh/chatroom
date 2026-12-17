import { describe, expect, it } from 'vitest';

import { getBacklogStatusBadge, getScoringBadge } from './presenters';

describe('getBacklogStatusBadge', () => {
  it('uses the purple status token for the pending review badge', () => {
    const badge = getBacklogStatusBadge('pending_user_review');
    expect(badge.label).toBe('Pending Review');
    expect(badge.classes).toContain('bg-chatroom-status-purple/15');
    expect(badge.classes).toContain('text-chatroom-status-purple');
  });

  it('uses muted text tokens for the remaining statuses', () => {
    expect(getBacklogStatusBadge('backlog').classes).toContain('text-chatroom-text-muted');
    expect(getBacklogStatusBadge('closed').classes).toContain('text-chatroom-text-muted');
  });
});

describe('getScoringBadge', () => {
  it.each([
    ['low', 'bg-chatroom-status-success/15 text-chatroom-status-success'],
    ['medium', 'bg-chatroom-status-warning/15 text-chatroom-status-warning'],
    ['high', 'bg-chatroom-status-error/15 text-chatroom-status-error'],
  ] as const)('maps %s to its chatroom status token', (level, expected) => {
    expect(getScoringBadge('value', level).classes).toBe(expected);
  });

  it('keeps the complexity and value labels', () => {
    expect(getScoringBadge('complexity', 'high').label).toBe('C:H');
    expect(getScoringBadge('value', 'low').label).toBe('V:L');
  });
});
