/**
 * Pure unit proof for the apply-to-machine token codec, source digest, and budget.
 *
 * The handler proof lives in `convex/applyToMachine.spec.ts`. These functions are
 * exported pure helpers so the staleness and budget contract is pinned without a database.
 */

import { describe, expect, test } from 'vitest';

import { APPLY_TO_MACHINE_BUDGET } from './agent-operation-limits';
import {
  applyToMachineSourceDigest,
  decodeApplyToMachineToken,
  encodeApplyToMachineToken,
  type ApplyToMachineReviewPayload,
} from './apply-to-machine';

const SOURCE_HEX = 'a'.repeat(64);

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

describe('apply to machine token codec', () => {
  test('round-trips a payload with a non-null team token and a null team', () => {
    const original = payload();
    const decoded = decodeApplyToMachineToken(encodeApplyToMachineToken(original));
    expect(decoded).toEqual(original);
  });

  test('returns null for a wrong version', () => {
    const token = encodeApplyToMachineToken({ ...payload(), v: 2 } as never);
    expect(decodeApplyToMachineToken(token)).toBeNull();
  });

  test('returns null for a non-hex source', () => {
    expect(
      decodeApplyToMachineToken(encodeApplyToMachineToken(payload({ source: 'xyz' })))
    ).toBeNull();
    expect(
      decodeApplyToMachineToken(encodeApplyToMachineToken(payload({ source: 'A'.repeat(64) })))
    ).toBeNull();
  });

  test('returns null for duplicate chatroom ids', () => {
    const duplicate = payload({
      targets: [
        { chatroomId: 'same', workspaceId: 'w1', team: null },
        { chatroomId: 'same', workspaceId: 'w2', team: null },
      ],
    });
    expect(decodeApplyToMachineToken(encodeApplyToMachineToken(duplicate))).toBeNull();
  });

  test('returns null for more than the target budget', () => {
    const targets = Array.from({ length: APPLY_TO_MACHINE_BUDGET.targets + 1 }, (_, index) => ({
      chatroomId: `chatroom-${index}`,
      workspaceId: `workspace-${index}`,
      team: null,
    }));
    expect(decodeApplyToMachineToken(encodeApplyToMachineToken(payload({ targets })))).toBeNull();
  });

  test('accepts exactly the target budget', () => {
    const targets = Array.from({ length: APPLY_TO_MACHINE_BUDGET.targets }, (_, index) => ({
      chatroomId: `chatroom-${index}`,
      workspaceId: `workspace-${index}`,
      team: null,
    }));
    const decoded = decodeApplyToMachineToken(encodeApplyToMachineToken(payload({ targets })));
    expect(decoded?.targets).toHaveLength(APPLY_TO_MACHINE_BUDGET.targets);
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

describe('apply to machine budget', () => {
  test('pins the budget contract', () => {
    expect(APPLY_TO_MACHINE_BUDGET).toEqual({
      workspaceScan: 1000,
      targets: 32,
      pairs: 128,
      statusRows: 512,
    });
  });
});
