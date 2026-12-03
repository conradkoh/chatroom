import { describe, expect, it } from 'vitest';

import { isPromptRecordCandidate } from './promptRecordCandidate';
import type { Message } from '../../../types/message';

function row(overrides: Partial<Message> = {}): Message {
  return {
    _id: 'msg-1',
    _creationTime: 1,
    content: '',
    type: 'message',
    senderRole: 'user',
    ...overrides,
  };
}

describe('isPromptRecordCandidate', () => {
  it('accepts a user message that created a task', () => {
    expect(isPromptRecordCandidate(row({ taskId: 'task-1' }))).toBe(true);
  });

  it('rejects a user message without a task link', () => {
    expect(isPromptRecordCandidate(row({}))).toBe(false);
  });

  it('rejects a queued user message, which has no task yet', () => {
    expect(isPromptRecordCandidate(row({ isQueued: true }))).toBe(false);
  });

  it('rejects a user message with a target role but no task', () => {
    expect(isPromptRecordCandidate(row({ targetRole: 'planner' }))).toBe(false);
  });

  it('rejects a handoff to the user', () => {
    expect(
      isPromptRecordCandidate(row({ type: 'handoff', senderRole: 'builder', targetRole: 'user' }))
    ).toBe(false);
  });

  it.each(['handoff', 'plan', 'grounding'] as const)('accepts an agent-target %s row', (type) => {
    expect(
      isPromptRecordCandidate(row({ type, senderRole: 'builder', targetRole: 'planner' }))
    ).toBe(true);
  });

  it('rejects a handoff with no target role', () => {
    expect(isPromptRecordCandidate(row({ type: 'handoff', senderRole: 'builder' }))).toBe(false);
  });

  it.each(['progress', 'notice', 'document', 'new-context'] as const)(
    'rejects a %s row even with an agent target',
    (type) => {
      expect(
        isPromptRecordCandidate(row({ type, senderRole: 'builder', targetRole: 'planner' }))
      ).toBe(false);
    }
  );

  it('is case-insensitive for roles', () => {
    expect(
      isPromptRecordCandidate(row({ senderRole: 'User', targetRole: 'Builder', taskId: 'task-1' }))
    ).toBe(true);
  });

  it('rejects an uppercase user target', () => {
    expect(
      isPromptRecordCandidate(row({ type: 'handoff', senderRole: 'builder', targetRole: 'USER' }))
    ).toBe(false);
  });
});
