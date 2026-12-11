/**
 * Login code — the randomness contract.
 *
 * Deterministic tests cannot judge randomness quality, so they assert the
 * observable properties: no `Math.random`, the alphabet and length, and unique
 * values across many calls.
 */

import { afterEach, describe, expect, test, vi } from 'vitest';

import { formatLoginCode, generateLoginCode } from './codeUtils';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('generateLoginCode', () => {
  test('uses the crypto RNG and never Math.random', () => {
    const randomSpy = vi.spyOn(Math, 'random').mockImplementation(() => {
      throw new Error('Math.random must not generate a login code');
    });

    const codes = Array.from({ length: 1_000 }, () => generateLoginCode());

    expect(randomSpy).not.toHaveBeenCalled();
    for (const code of codes) expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    expect(new Set(codes).size).toBeGreaterThan(990);
  });
});

describe('formatLoginCode', () => {
  test('keeps the dash-after-four form', () => {
    expect(formatLoginCode('ABCD1234')).toBe('ABCD-1234');
  });

  test('leaves a value of the wrong length unchanged', () => {
    expect(formatLoginCode('ABC')).toBe('ABC');
  });
});
