import { describe, expect, it } from 'vitest';

import { hashWorkspaceUnit } from './workspace-unit-hash.js';

describe('hashWorkspaceUnit', () => {
  it('returns the SHA-1 hex digest of the canonical unit text', () => {
    expect(hashWorkspaceUnit({ kind: 'checks', headCommitStatus: null })).toBe(
      '0e15ed7134562ba3294b884396dbe4d07a413f3e'
    );
  });
});
