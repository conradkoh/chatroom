import { describe, expect, test } from 'vitest';

import { FALLBACK_RESTING_BRANCHES, isRestingBranch } from './resting-branch';

describe('FALLBACK_RESTING_BRANCHES', () => {
  test('holds main and master', () => {
    expect([...FALLBACK_RESTING_BRANCHES]).toEqual(['main', 'master']);
  });
});

describe('isRestingBranch', () => {
  test('treats the resolved default branch as resting and other names as work', () => {
    expect(isRestingBranch('trunk', 'trunk')).toBe(true);
    expect(isRestingBranch('main', 'trunk')).toBe(false);
    expect(isRestingBranch('master', 'trunk')).toBe(false);
    expect(isRestingBranch('feat/x', 'trunk')).toBe(false);
  });

  test('falls back to main and master when the default branch is unknown', () => {
    for (const unknown of [undefined, null, '', '   ']) {
      expect(isRestingBranch('main', unknown)).toBe(true);
      expect(isRestingBranch('master', unknown)).toBe(true);
      expect(isRestingBranch('develop', unknown)).toBe(false);
    }
  });

  test('never treats blank, missing or detached HEAD as resting', () => {
    expect(isRestingBranch(undefined, 'main')).toBe(false);
    expect(isRestingBranch('', 'main')).toBe(false);
    expect(isRestingBranch('   ', 'main')).toBe(false);
    expect(isRestingBranch('HEAD', 'main')).toBe(false);
  });

  test('trims whitespace on both names before matching', () => {
    expect(isRestingBranch('  main  ', undefined)).toBe(true);
    expect(isRestingBranch(' main ', 'trunk')).toBe(false);
    expect(isRestingBranch('staging', '  staging  ')).toBe(true);
  });
});
