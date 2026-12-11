import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import { classifyFailure, describeFailure, MachineSyncRetryable } from './failure.js';

function convex(code: string): ConvexError<{ code: string }> {
  return new ConvexError({ code });
}

describe('backend delete failure classification', () => {
  it('treats a type conflict as permanent', () => {
    expect(classifyFailure(convex('MACHINE_TYPE_CONFLICT'))).toBe('permanent');
  });

  it('treats a foreign owner as permanent', () => {
    expect(classifyFailure(convex('NOT_AUTHORIZED_MACHINE'))).toBe('permanent');
  });

  it('treats invalid backend delete input as permanent', () => {
    expect(classifyFailure(convex('VALIDATION_ERROR'))).toBe('permanent');
  });

  it('treats a missing machine on delete as converged', () => {
    expect(classifyFailure(convex('MACHINE_NOT_FOUND'))).toBe('converged');
  });

  it('retries a missing or invalid session', () => {
    expect(classifyFailure(convex('NOT_AUTHENTICATED'))).toBe('retryable');
    expect(classifyFailure(new MachineSyncRetryable('no-session'))).toBe('retryable');
  });

  it('retries a network failure', () => {
    expect(classifyFailure(new Error('fetch failed'))).toBe('retryable');
  });

  it('retries an unknown failure rather than dropping the entry', () => {
    expect(classifyFailure(new Error('unexpected reply'))).toBe('retryable');
  });

  it('describes a Convex error by its message', () => {
    expect(describeFailure(new ConvexError({ code: 'X', message: 'Machine refused' }))).toBe(
      'Machine refused'
    );
  });
});
