import { describe, expect, it } from 'vitest';

import {
  composerCheckFailureLine,
  startControlCheckFailureLine,
  withCheckFailure,
} from './favouritesCheckCopy';

describe('favourites check failure copy', () => {
  it('uses the required timeout lines', () => {
    expect(composerCheckFailureLine('timeout')).toBe(
      'The favourites check timed out. Your message was sent. Agents started with their current configuration.'
    );
    expect(startControlCheckFailureLine('timeout')).toBe(
      'The favourites check timed out. Agents started with their current configuration.'
    );
  });

  it('adds a warning line after an existing feedback draft', () => {
    expect(
      withCheckFailure({ tone: 'error', message: 'Start failed' }, 'error', 'Check failed')
    ).toEqual({
      tone: 'error',
      message: 'Start failed',
      items: ['Check failed'],
    });
  });
});
