import { describe, expect, it } from 'vitest';

import { getMessageBodyLabel } from './messageBodyLabel';

describe('getMessageBodyLabel', () => {
  it('returns Plan content for plan messages', () => {
    expect(getMessageBodyLabel({ type: 'plan' })).toBe('Plan content');
  });

  it('returns Grounding content for grounding messages', () => {
    expect(getMessageBodyLabel({ type: 'grounding' })).toBe('Grounding content');
  });

  it('returns Handoff content for handoff messages', () => {
    expect(getMessageBodyLabel({ type: 'handoff' })).toBe('Handoff content');
  });

  it('returns Message content for other message types', () => {
    expect(getMessageBodyLabel({ type: 'message' })).toBe('Message content');
  });
});
