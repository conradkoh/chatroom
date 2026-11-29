import { describe, expect, it } from 'vitest';

import { breakoutSeedFromItem } from './backlogSeed';

/** The seed title for one content string; the item id is irrelevant to title derivation. */
function titleOf(content: string): string {
  return breakoutSeedFromItem({ _id: 'bl-1' as never, content }).title;
}

describe('breakoutSeedFromItem title', () => {
  it('uses the first plain-text line after stripping markdown block markers', () => {
    expect(titleOf('## Fix the flaky upload retry\n\nBody')).toBe('Fix the flaky upload retry');
    expect(titleOf('- [ ] Rotate the staging token')).toBe('Rotate the staging token');
    expect(titleOf('1. **Patch** the uploader')).toBe('Patch the uploader');
    expect(titleOf('See [the runbook](https://x/y) first')).toBe('See the runbook first');
  });

  it('skips fenced code markers and uses the first line inside the fence', () => {
    expect(titleOf('```ts\nconst a = 1;\n```')).toBe('const a = 1;');
  });

  it('falls back when the content has no plain-text line', () => {
    expect(titleOf('   \n\n')).toBe('Backlog item');
  });

  it('truncates to the 100-character name limit with an ellipsis', () => {
    const title = titleOf('a'.repeat(150));
    expect(title).toHaveLength(100);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('breakoutSeedFromItem', () => {
  it('carries the item id and its derived title', () => {
    expect(breakoutSeedFromItem({ _id: 'bl-1' as never, content: '# Task one' })).toEqual({
      backlogItemId: 'bl-1',
      title: 'Task one',
    });
  });
});
