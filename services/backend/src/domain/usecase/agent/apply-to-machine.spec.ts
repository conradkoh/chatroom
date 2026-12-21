/**
 * Pure unit proof for the apply-to-machine source digest.
 *
 * The handler proof lives in `convex/applyToMachine.spec.ts`. The digest is an
 * exported pure helper, so the staleness contract is pinned without a database.
 */

import { describe, expect, test } from 'vitest';

import { applyToMachineSourceDigest } from './apply-to-machine';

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

describe('apply to machine source digest', () => {
  test('is 64 lowercase hex characters', async () => {
    expect(await applyToMachineSourceDigest(base)).toMatch(/^[0-9a-f]{64}$/);
  });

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
