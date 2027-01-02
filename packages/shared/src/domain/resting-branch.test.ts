import { describe, expect, test } from 'vitest';

import { FALLBACK_RESTING_BRANCHES, getRestingBranches, isRestingBranch } from './resting-branch';

describe('getRestingBranches', () => {
  test('uses the resolved default branch alone', () => {
    expect([...getRestingBranches('trunk')]).toEqual(['trunk']);
  });

  test('falls back to main and master when the default branch is unknown', () => {
    for (const unknown of [undefined, null, '', '   ']) {
      expect([...getRestingBranches(unknown)]).toEqual([...FALLBACK_RESTING_BRANCHES]);
    }
  });

  test('trims the resolved default branch', () => {
    expect([...getRestingBranches('  staging  ')]).toEqual(['staging']);
  });
});

describe('isRestingBranch', () => {
  test('treats the resolved default branch as resting and other names as work', () => {
    expect(isRestingBranch('trunk', 'trunk')).toBe(true);
    expect(isRestingBranch('main', 'trunk')).toBe(false);
    expect(isRestingBranch('master', 'trunk')).toBe(false);
    expect(isRestingBranch('feat/x', 'trunk')).toBe(false);
  });

  test('treats main and master as resting when the default branch is unknown', () => {
    expect(isRestingBranch('main', undefined)).toBe(true);
    expect(isRestingBranch('master', null)).toBe(true);
    expect(isRestingBranch('develop', undefined)).toBe(false);
  });

  test('never treats blank, missing or detached HEAD as resting', () => {
    expect(isRestingBranch(undefined, 'main')).toBe(false);
    expect(isRestingBranch('', 'main')).toBe(false);
    expect(isRestingBranch('   ', 'main')).toBe(false);
    expect(isRestingBranch('HEAD', 'main')).toBe(false);
  });

  test('trims whitespace before matching', () => {
    expect(isRestingBranch('  main  ', undefined)).toBe(true);
    expect(isRestingBranch(' main ', 'trunk')).toBe(false);
  });
});
