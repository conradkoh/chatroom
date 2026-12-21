/**
 * Pure unit proof for the apply-to-machine review token and source digest.
 *
 * The handler proof lives in `convex/applyToMachine.spec.ts`. These functions are
 * exported pure helpers so the staleness and shape contract is pinned without a database.
 */

import { describe, expect, test } from 'vitest';

import { APPLY_TO_MACHINE_BUDGET } from './agent-operation-limits';
import {
  applyToMachineSourceDigest,
  decodeApplyToMachineToken,
  encodeApplyToMachineToken,
  type ApplyToMachineReviewPayload,
} from './apply-to-machine-token';

const SOURCE_HEX = 'a'.repeat(64);

/** Independent base64url encoder so a test does not reuse the codec it checks. */
function base64Url(value: unknown): string {
  const bytes = new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function payload(
  overrides: Partial<ApplyToMachineReviewPayload> = {}
): ApplyToMachineReviewPayload {
  return {
    v: 1,
    source: SOURCE_HEX,
    targets: [
      {
        chatroomId: 'chatroom-one',
        workspaceId: 'workspace-one',
        team: { teamStructureId: 'trio@1', updatedAt: 100 },
      },
      { chatroomId: 'chatroom-two', workspaceId: 'workspace-two', team: null },
    ],
    ...overrides,
  };
}

function targetCount(count: number): ApplyToMachineReviewPayload['targets'] {
  return Array.from({ length: count }, (_, index) => ({
    chatroomId: `chatroom-${index}`,
    workspaceId: `workspace-${index}`,
    team: null,
  }));
}

describe('apply to machine token: accepted payloads', () => {
  test('round-trips a payload with a non-null team token and a null team', () => {
    const original = payload();
    expect(decodeApplyToMachineToken(encodeApplyToMachineToken(original))).toEqual(original);
  });

  test('accepts exactly the target budget', () => {
    const token = encodeApplyToMachineToken(
      payload({ targets: targetCount(APPLY_TO_MACHINE_BUDGET.targets) })
    );
    expect(decodeApplyToMachineToken(token)?.targets).toHaveLength(APPLY_TO_MACHINE_BUDGET.targets);
  });
});

describe('apply to machine token: rejected payloads', () => {
  const invalidPayloads: [label: string, value: unknown][] = [
    ['a wrong version', { v: 2, source: SOURCE_HEX, targets: [] }],
    ['a non-hex source', { v: 1, source: 'xyz', targets: [] }],
    ['an uppercase source', { v: 1, source: 'A'.repeat(64), targets: [] }],
    ['a missing source', { v: 1, targets: [] }],
    ['targets that are not an array', { v: 1, source: SOURCE_HEX, targets: 'none' }],
    ['a payload that is not an object', [{ v: 1, source: SOURCE_HEX, targets: [] }]],
    [
      'duplicate chatroom ids',
      {
        v: 1,
        source: SOURCE_HEX,
        targets: [
          { chatroomId: 'same', workspaceId: 'w1', team: null },
          { chatroomId: 'same', workspaceId: 'w2', team: null },
        ],
      },
    ],
    [
      'an empty chatroom id',
      { v: 1, source: SOURCE_HEX, targets: [{ chatroomId: '', workspaceId: 'w1', team: null }] },
    ],
    [
      'a non-object team token',
      {
        v: 1,
        source: SOURCE_HEX,
        targets: [{ chatroomId: 'c1', workspaceId: 'w1', team: 'trio@1' }],
      },
    ],
    [
      'a non-finite team timestamp',
      {
        v: 1,
        source: SOURCE_HEX,
        targets: [
          {
            chatroomId: 'c1',
            workspaceId: 'w1',
            team: { teamStructureId: 'trio@1', updatedAt: Number.POSITIVE_INFINITY },
          },
        ],
      },
    ],
    [
      'a missing team token',
      { v: 1, source: SOURCE_HEX, targets: [{ chatroomId: 'c1', workspaceId: 'w1' }] },
    ],
  ];

  test.each(invalidPayloads)('returns null for %s', (_label, value) => {
    expect(decodeApplyToMachineToken(base64Url(value))).toBeNull();
  });

  test('returns null for more than the target budget', () => {
    const token = encodeApplyToMachineToken(
      payload({ targets: targetCount(APPLY_TO_MACHINE_BUDGET.targets + 1) })
    );
    expect(decodeApplyToMachineToken(token)).toBeNull();
  });

  test('returns null for malformed base64', () => {
    expect(decodeApplyToMachineToken('!!!not-base64!!!')).toBeNull();
  });

  test('returns null for malformed JSON', () => {
    expect(decodeApplyToMachineToken(base64Url('{not json'))).toBeNull();
  });
});

describe('apply to machine source digest', () => {
  const base = {
    chatroomId: 'chatroom-source',
    workspaceId: 'workspace-source',
    machineId: 'machine-source',
    team: { teamStructureId: 'trio@1', updatedAt: 100 },
    entries: [
      { role: 'coordinator', agentHarness: 'opencode-sdk', model: 'openai/gpt-4' },
      { role: 'builder', agentHarness: 'codex-sdk', model: 'gpt-5' },
    ],
  };

  test('is stable across model surrounding whitespace', async () => {
    const trimmed = await applyToMachineSourceDigest(base);
    const padded = await applyToMachineSourceDigest({
      ...base,
      entries: [
        { ...base.entries[0]!, model: '  openai/gpt-4  ' },
        { ...base.entries[1]!, model: '\tgpt-5\n' },
      ],
    });
    expect(padded).toBe(trimmed);
  });

  test('changes when any source field changes', async () => {
    const digest = await applyToMachineSourceDigest(base);
    const variants = [
      { ...base, chatroomId: 'chatroom-other' },
      { ...base, workspaceId: 'workspace-other' },
      { ...base, machineId: 'machine-other' },
      { ...base, team: { teamStructureId: 'duo@1', updatedAt: 100 } },
      { ...base, team: { teamStructureId: 'trio@1', updatedAt: 101 } },
      {
        ...base,
        entries: [{ ...base.entries[0]!, role: 'reviewer' }, base.entries[1]!],
      },
      {
        ...base,
        entries: [{ ...base.entries[0]!, agentHarness: 'codex-sdk' }, base.entries[1]!],
      },
      {
        ...base,
        entries: [{ ...base.entries[0]!, model: 'anthropic/claude' }, base.entries[1]!],
      },
      { ...base, entries: [...base.entries].reverse() },
    ];
    for (const variant of variants) {
      expect(await applyToMachineSourceDigest(variant)).not.toBe(digest);
    }
  });
});
