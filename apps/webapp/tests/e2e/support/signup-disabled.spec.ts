import { ConvexError } from 'convex/values';
import { describe, expect, it } from 'vitest';

import { isSignupDisabledError } from './signup-disabled';

describe('isSignupDisabledError', () => {
  it('recognises SIGNUP_DISABLED in the ConvexError payload', () => {
    const error = new ConvexError({
      code: 'SIGNUP_DISABLED',
      message: 'Self-signup is not enabled',
    });

    expect(isSignupDisabledError(error)).toBe(true);
  });

  it('trusts the payload code over the message text', () => {
    const error = new ConvexError({ code: 'SIGNUP_DISABLED', message: 'Invite required' });

    expect(isSignupDisabledError(error)).toBe(true);
  });

  it('recognises the message when an error wrapper drops the payload', () => {
    expect(isSignupDisabledError(new Error('Self-signup is not enabled'))).toBe(true);
  });

  it('recognises the raw rejection text without an Error wrapper', () => {
    expect(
      isSignupDisabledError(
        '[CONVEX M(auth:loginAnon)] Server Error: SIGNUP_DISABLED: Self-signup is not enabled'
      )
    ).toBe(true);
  });

  it('does not classify another backend error code', () => {
    const error = new ConvexError({
      code: 'FEATURE_DISABLED',
      message: 'Login functionality is currently disabled',
    });

    expect(isSignupDisabledError(error)).toBe(false);
  });

  it('does not classify an unrelated failure', () => {
    expect(isSignupDisabledError(new Error('Could not find public function'))).toBe(false);
  });

  it('does not classify missing or malformed values', () => {
    expect(isSignupDisabledError(undefined)).toBe(false);
    expect(isSignupDisabledError(null)).toBe(false);
    expect(isSignupDisabledError({ data: null })).toBe(false);
    expect(isSignupDisabledError({ data: { code: 42 } })).toBe(false);
  });
});
