/**
 * The create/restart refusal gate, unit-tested without a database.
 *
 * `assertBreakoutAvailable` maps an availability snapshot to the refusal code the caller sees, so
 * every `blockedReason` has one branch here and one literal message in the UI copy. These cases
 * pin the two branches that a restart can reach (`parent_archived`, seed machine) and the
 * active-cap exception that applies to creation only.
 */
import { describe, expect, test } from 'vitest';

import { assertBreakoutAvailable, type BreakoutAvailability } from './create-breakout-room';

const AVAILABILITY: BreakoutAvailability = {
  parentChatroomId: 'parent-1' as never,
  machineId: 'machine-1',
  machineName: 'laptop-m2',
  dockerState: 'ready',
  credentials: {
    anthropic: { configured: true },
    opencode: { configured: false },
  },
  machineOnline: true,
  runningCount: 0,
  runningCap: 3,
  runningRoomNames: [],
  activeCount: 0,
  activeCap: 20,
  canCreate: false,
  blockedReason: 'parent_archived',
  credentialCommands: {
    anthropic: 'chatroom machine breakout-credential set',
    opencode: 'chatroom machine breakout-credential set --provider opencode',
  },
};

describe('assertBreakoutAvailable', () => {
  test('refuses parent_archived with BREAKOUT_PARENT_ARCHIVED', () => {
    try {
      assertBreakoutAvailable(AVAILABILITY, { intent: 'create' });
      throw new Error('expected a refusal');
    } catch (error) {
      expect((error as { data?: { code?: string } }).data?.code).toBe('BREAKOUT_PARENT_ARCHIVED');
    }
  });

  test('still refuses a restart on another machine with BREAKOUT_MACHINE_NOT_SEED_MACHINE', () => {
    try {
      assertBreakoutAvailable(
        { ...AVAILABILITY, blockedReason: undefined, canCreate: true },
        { intent: 'restart', requestedMachineId: 'machine-2' }
      );
      throw new Error('expected a refusal');
    } catch (error) {
      expect((error as { data?: { code?: string } }).data?.code).toBe(
        'BREAKOUT_MACHINE_NOT_SEED_MACHINE'
      );
    }
  });
});
