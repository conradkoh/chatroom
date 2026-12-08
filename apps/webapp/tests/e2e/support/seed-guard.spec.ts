import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import { E2E_URL_DOC_PATH } from './env';
import { isSessionMismatchError, sessionMismatchMessage } from './seed-guard';

describe('isSessionMismatchError', () => {
  it('recognises NOT_AUTHENTICATED from the ConvexError payload', () => {
    const error = new ConvexError({ code: 'NOT_AUTHENTICATED', message: 'Not authenticated' });
    expect(isSessionMismatchError(error)).toBe(true);
  });

  it('recognises a session that the reached deployment does not know', () => {
    const error = new ConvexError({ code: 'NOT_FOUND', message: 'Session has no user' });
    expect(isSessionMismatchError(error)).toBe(true);
  });

  it('does not classify a disabled seeding gate', () => {
    const error = new ConvexError({
      code: 'FORBIDDEN',
      message: 'E2E seeding is disabled.',
    });
    expect(isSessionMismatchError(error)).toBe(false);
  });

  it('recognises a plain error that reports the missing session', () => {
    expect(isSessionMismatchError(new Error('Session has no user'))).toBe(true);
  });

  it('does not classify an unrelated error', () => {
    expect(isSessionMismatchError(new Error('Could not find public function'))).toBe(false);
  });
});

describe('sessionMismatchMessage', () => {
  it('names the reached deployment, the local override, and the doc path', () => {
    const message = sessionMismatchMessage(
      'https://wonderful-raven-192.convex.cloud',
      'http://127.0.0.1:3210'
    );

    expect(message).toContain('https://wonderful-raven-192.convex.cloud');
    expect(message).toContain('http://127.0.0.1:3210');
    expect(message).toContain('NEXT_PUBLIC_CONVEX_URL=http://127.0.0.1:3210 pnpm e2e');
    expect(message).toContain(E2E_URL_DOC_PATH);
  });

  it('still names the override and the doc path when the local URL is unknown', () => {
    const message = sessionMismatchMessage('https://example.convex.cloud', undefined);

    expect(message).toContain('NEXT_PUBLIC_CONVEX_URL=<url> pnpm e2e');
    expect(message).toContain(E2E_URL_DOC_PATH);
  });
});
