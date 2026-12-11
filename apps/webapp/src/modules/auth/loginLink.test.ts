import { describe, expect, it } from 'vitest';

import {
  clearLoginLinkFragment,
  formatRetryWait,
  loginLinkFailureMessage,
  mapVerifyFailure,
  parseLoginLinkFragment,
  readLoginLinkIntent,
} from './loginLink';

describe('parseLoginLinkFragment', () => {
  it('normalizes case, dashes, and spaces into an 8-character code', () => {
    expect(parseLoginLinkFragment('#code=abcd-1234')).toEqual({
      kind: 'valid',
      code: 'ABCD1234',
    });
    expect(parseLoginLinkFragment('#code=ab cd 1234')).toEqual({
      kind: 'valid',
      code: 'ABCD1234',
    });
  });

  it('keeps a short code as malformed', () => {
    expect(parseLoginLinkFragment('#code=SHORT')).toEqual({
      kind: 'malformed',
      code: 'SHORT',
    });
  });

  it('keeps an invalid character as malformed', () => {
    expect(parseLoginLinkFragment('#code=AB!CD1234')).toEqual({
      kind: 'malformed',
      code: 'AB!CD1234',
    });
  });

  it('returns null when there is no code entry', () => {
    expect(parseLoginLinkFragment('')).toBeNull();
    expect(parseLoginLinkFragment('#')).toBeNull();
    expect(parseLoginLinkFragment('#code=')).toBeNull();
    expect(parseLoginLinkFragment('#section')).toBeNull();
    expect(parseLoginLinkFragment('#CODE=ABCD1234')).toBeNull();
  });
});

describe('readLoginLinkIntent', () => {
  it('reads the fragment from the browser location', () => {
    window.history.replaceState({}, '', '/login/code#code=ABCD-1234');
    expect(readLoginLinkIntent()).toEqual({ kind: 'valid', code: 'ABCD1234' });
  });
});

describe('clearLoginLinkFragment', () => {
  it('removes the fragment and keeps the pathname', () => {
    window.history.replaceState({}, '', '/login/code#code=ABCD-1234');

    clearLoginLinkFragment();

    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/login/code');
  });

  it('is idempotent when there is no fragment', () => {
    window.history.replaceState({}, '', '/login/code');

    clearLoginLinkFragment();
    clearLoginLinkFragment();

    expect(window.location.pathname).toBe('/login/code');
  });
});

describe('mapVerifyFailure', () => {
  it('maps each backend reason to its rendered failure', () => {
    expect(mapVerifyFailure('code_expired')).toBe('expired');
    expect(mapVerifyFailure('invalid_code')).toBe('invalid');
    expect(mapVerifyFailure('rate_limited')).toBe('rate_limited');
    expect(mapVerifyFailure('user_not_found')).toBe('account_missing');
    expect(mapVerifyFailure('feature_disabled')).toBe('disabled');
  });

  it('treats an unknown or missing reason as a network failure', () => {
    expect(mapVerifyFailure('anything_else')).toBe('network');
    expect(mapVerifyFailure(undefined)).toBe('network');
  });
});

describe('formatRetryWait', () => {
  it('formats seconds as m:ss', () => {
    expect(formatRetryWait(872)).toBe('14:32');
    expect(formatRetryWait(5)).toBe('0:05');
    expect(formatRetryWait(0)).toBe('0:00');
  });
});

describe('loginLinkFailureMessage', () => {
  it('returns the exact copy for each failure', () => {
    expect(loginLinkFailureMessage('expired')).toBe(
      'This login link expired after 1 minute. Run "chatroom auth login-url" to create a new link.'
    );
    expect(loginLinkFailureMessage('invalid')).toBe(
      'This login link is no longer valid. It may already have been used. Run "chatroom auth login-url" to create a new link.'
    );
    expect(loginLinkFailureMessage('malformed')).toBe(
      'This login link is not valid. Run "chatroom auth login-url" to create a new link.'
    );
    expect(loginLinkFailureMessage('account_missing')).toBe(
      'This login link belongs to an account that no longer exists.'
    );
    expect(loginLinkFailureMessage('network')).toBe(
      'Could not verify the login link. Check your connection, then try again or run "chatroom auth login-url" for a new link.'
    );
    expect(loginLinkFailureMessage('disabled')).toBe('Login is disabled on this deployment.');
    expect(loginLinkFailureMessage('rate_limited')).toBeNull();
  });
});
