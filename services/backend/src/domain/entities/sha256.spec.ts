/**
 * SHA-256 helper — unit tests.
 *
 * The digest is a stored value, so it is pinned against a published vector, not
 * recomputed with the same helper.
 */

import { describe, expect, it } from 'vitest';

import { sha256Hex } from './sha256';

describe('sha256Hex', () => {
  it('matches the known SHA-256 of "abc"', async () => {
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('returns 64 lowercase hex characters for an empty string', async () => {
    expect(await sha256Hex('')).toMatch(/^[0-9a-f]{64}$/);
  });
});
