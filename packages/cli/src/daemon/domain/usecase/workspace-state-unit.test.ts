import { describe, expect, it } from 'vitest';

import { canonicalWorkspaceUnitText } from './workspace-state-unit.js';
import type { WorkspaceStateUnit } from '../entities/workspace-state-unit.js';

const CHECK_A = { name: 'build', status: 'completed', conclusion: 'success' };
const CHECK_B = { name: 'lint', status: 'completed', conclusion: 'failure' };
const CHECK_C = { name: 'build', status: 'in_progress', conclusion: null };

// Canonical order: name, then status ('build'/'completed' < 'build'/'in_progress' < 'lint').
const CHECKS_ORDERED = {
  kind: 'checks',
  headCommitStatus: { state: 'failure', totalCount: 3, checkRuns: [CHECK_A, CHECK_C, CHECK_B] },
} satisfies WorkspaceStateUnit;
const CHECKS_SHUFFLED: WorkspaceStateUnit = {
  kind: 'checks',
  headCommitStatus: { state: 'failure', totalCount: 3, checkRuns: [CHECK_C, CHECK_B, CHECK_A] },
};

const REMOTE_A = { name: 'origin', url: 'git@github.com:a/b.git' };
const REMOTE_B = { name: 'fork', url: 'git@github.com:c/b.git' };

const PR_1 = {
  prNumber: 1,
  title: 'one',
  url: 'https://example.test/1',
  headRefName: 'one',
  state: 'OPEN',
};
const PR_2 = {
  prNumber: 2,
  title: 'two',
  url: 'https://example.test/2',
  headRefName: 'two',
  state: 'OPEN',
};

const COMMAND_ROOT = { name: 'test', script: 'vitest', source: 'package.json' as const };
const COMMAND_SUB = {
  name: 'test',
  script: 'vitest',
  source: 'package.json' as const,
  subWorkspace: { type: 'npm', path: 'packages/a', name: '@ws/a' },
};
const COMMAND_TURBO = { name: 'build', script: 'turbo build', source: 'turbo.json' as const };

describe('canonicalWorkspaceUnitText', () => {
  it('does not mutate its input when sorting array-valued fields', () => {
    const input: WorkspaceStateUnit = { kind: 'remotes', remotes: [REMOTE_B, REMOTE_A] };
    const snapshot = JSON.parse(JSON.stringify(input));
    canonicalWorkspaceUnitText(input);
    expect(input).toEqual(snapshot);
  });

  it('serializes a unit with null checks status', () => {
    expect(canonicalWorkspaceUnitText({ kind: 'checks', headCommitStatus: null })).toBe(
      '{"kind":"checks","headCommitStatus":null}'
    );
  });

  it('is equal for checks inputs that differ only in array order', () => {
    expect(canonicalWorkspaceUnitText(CHECKS_SHUFFLED)).toBe(
      canonicalWorkspaceUnitText(CHECKS_ORDERED)
    );
  });

  it('is equal for remotes and pull requests that differ only in array order', () => {
    expect(canonicalWorkspaceUnitText({ kind: 'remotes', remotes: [REMOTE_A, REMOTE_B] })).toBe(
      canonicalWorkspaceUnitText({ kind: 'remotes', remotes: [REMOTE_B, REMOTE_A] })
    );
    expect(
      canonicalWorkspaceUnitText({ kind: 'pullRequests', openPullRequests: [PR_1, PR_2] })
    ).toBe(canonicalWorkspaceUnitText({ kind: 'pullRequests', openPullRequests: [PR_2, PR_1] }));
  });

  it('is equal for commands that differ only in array order', () => {
    expect(
      canonicalWorkspaceUnitText({
        kind: 'commands',
        commands: [COMMAND_ROOT, COMMAND_SUB, COMMAND_TURBO],
      })
    ).toBe(
      canonicalWorkspaceUnitText({
        kind: 'commands',
        commands: [COMMAND_TURBO, COMMAND_SUB, COMMAND_ROOT],
      })
    );
  });

  it('changes when a presentation field changes', () => {
    const base = canonicalWorkspaceUnitText(CHECKS_ORDERED);
    const stateChanged = canonicalWorkspaceUnitText({
      kind: 'checks',
      headCommitStatus: { ...CHECKS_ORDERED.headCommitStatus, state: 'success' },
    });
    const conclusionChanged = canonicalWorkspaceUnitText({
      kind: 'checks',
      headCommitStatus: {
        ...CHECKS_ORDERED.headCommitStatus,
        checkRuns: [CHECK_A, { ...CHECK_B, conclusion: 'success' }, CHECK_C],
      },
    });
    expect(stateChanged).not.toBe(base);
    expect(conclusionChanged).not.toBe(base);

    const urlChanged = canonicalWorkspaceUnitText({
      kind: 'remotes',
      remotes: [REMOTE_A, { ...REMOTE_B, url: 'https://elsewhere.test/b.git' }],
    });
    expect(urlChanged).not.toBe(
      canonicalWorkspaceUnitText({ kind: 'remotes', remotes: [REMOTE_A, REMOTE_B] })
    );
  });
});
