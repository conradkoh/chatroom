import { describe, expect, test } from 'vitest';

import {
  BREAKOUT_ACTIVE_CAP_PER_PARENT,
  BREAKOUT_LIFECYCLE_ERROR_CODES,
  BREAKOUT_PROVISIONING_STALL_MS,
  BREAKOUT_PROVIDER_FOR_HARNESS,
  BREAKOUT_RUNNING_CAP_PER_MACHINE,
  BREAKOUT_SUPPORTED_HARNESSES,
  breakoutContainerName,
  deriveBreakoutDisplayStatus,
  needsUserAttention,
  isBreakoutProvisioningStalled,
  resolveCommandSurface,
  type BreakoutLifecycle,
} from './breakout-room';

describe('breakoutContainerName', () => {
  test('prefixes the chatroom id with the stable container prefix', () => {
    expect(breakoutContainerName('jn7abc')).toBe('chatroom-breakout-jn7abc');
  });
});

describe('resolveCommandSurface', () => {
  test('a main room uses the main surface', () => {
    expect(resolveCommandSurface({})).toBe('main');
  });

  test('a room with a breakout parent uses the breakout surface', () => {
    expect(resolveCommandSurface({ breakoutParentId: 'jd7parent' })).toBe('breakout');
  });
});

describe('needsUserAttention', () => {
  test('nothing raised yet', () => {
    expect(needsUserAttention({})).toBe(false);
  });

  test('a trigger after the last look raises the indicator', () => {
    expect(needsUserAttention({ handoffToUserAt: 200, seenAt: 100 })).toBe(true);
  });

  test('a trigger before the last look is already cleared', () => {
    expect(needsUserAttention({ handoffToUserAt: 100, seenAt: 200 })).toBe(false);
  });

  test('seen at the same instant as the trigger is cleared', () => {
    expect(needsUserAttention({ agentErrorAt: 100, seenAt: 100 })).toBe(false);
  });

  test('the latest of several triggers decides', () => {
    expect(needsUserAttention({ handoffToUserAt: 100, backlogReviewAt: 300, seenAt: 200 })).toBe(
      true
    );
    expect(needsUserAttention({ handoffToUserAt: 300, backlogReviewAt: 100, seenAt: 200 })).toBe(
      true
    );
  });
});

describe('deriveBreakoutDisplayStatus', () => {
  const cases: {
    name: string;
    input: {
      lifecycle: BreakoutLifecycle;
      machineOnline: boolean;
      needsUser: boolean;
      hasInProgressTask: boolean;
    };
    expected: string;
  }[] = [
    {
      name: 'retired wins over everything, even an offline machine',
      input: {
        lifecycle: 'retired',
        machineOnline: false,
        needsUser: true,
        hasInProgressTask: true,
      },
      expected: 'retired',
    },
    {
      name: 'offline machine wins over failed lifecycle and attention',
      input: {
        lifecycle: 'failed',
        machineOnline: false,
        needsUser: true,
        hasInProgressTask: false,
      },
      expected: 'machine_offline',
    },
    {
      name: 'offline machine wins over a provisioning room',
      input: {
        lifecycle: 'provisioning',
        machineOnline: false,
        needsUser: false,
        hasInProgressTask: false,
      },
      expected: 'machine_offline',
    },
    {
      name: 'failed wins over attention',
      input: {
        lifecycle: 'failed',
        machineOnline: true,
        needsUser: true,
        hasInProgressTask: true,
      },
      expected: 'failed',
    },
    {
      name: 'provisioning shows starting',
      input: {
        lifecycle: 'provisioning',
        machineOnline: true,
        needsUser: true,
        hasInProgressTask: false,
      },
      expected: 'starting',
    },
    {
      name: 'stopped wins over attention',
      input: {
        lifecycle: 'stopped',
        machineOnline: true,
        needsUser: true,
        hasInProgressTask: false,
      },
      expected: 'stopped',
    },
    {
      name: 'waiting for the user wins over an in-progress task',
      input: {
        lifecycle: 'running',
        machineOnline: true,
        needsUser: true,
        hasInProgressTask: true,
      },
      expected: 'waiting_for_you',
    },
    {
      name: 'running with an in-progress task',
      input: {
        lifecycle: 'running',
        machineOnline: true,
        needsUser: false,
        hasInProgressTask: true,
      },
      expected: 'running',
    },
    {
      name: 'online and quiet is idle',
      input: {
        lifecycle: 'running',
        machineOnline: true,
        needsUser: false,
        hasInProgressTask: false,
      },
      expected: 'idle',
    },
  ];

  for (const { name, input, expected } of cases) {
    test(name, () => {
      expect(deriveBreakoutDisplayStatus(input)).toBe(expected);
    });
  }
});

describe('breakout constants', () => {
  test('caps match the product decision (3 running per machine, 20 active per parent)', () => {
    expect(BREAKOUT_RUNNING_CAP_PER_MACHINE).toBe(3);
    expect(BREAKOUT_ACTIVE_CAP_PER_PARENT).toBe(20);
  });

  test('the room image runs the three container harnesses and maps each to its provider', () => {
    expect([...BREAKOUT_SUPPORTED_HARNESSES]).toEqual(['claude-sdk', 'opencode-sdk', 'pi-sdk']);
    expect(BREAKOUT_PROVIDER_FOR_HARNESS).toEqual({
      'claude-sdk': 'anthropic',
      'opencode-sdk': 'opencode',
      'pi-sdk': 'opencode',
    });
  });

  test('daemon-only lifecycle failure codes are exactly the eight documented ones', () => {
    expect([...BREAKOUT_LIFECYCLE_ERROR_CODES]).toEqual([
      'BREAKOUT_SEED_FAILED',
      'BREAKOUT_IMAGE_UNAVAILABLE',
      'BREAKOUT_CONTAINER_START_FAILED',
      'BREAKOUT_CONTAINER_NAME_CONFLICT',
      'BREAKOUT_GATEWAY_UNAVAILABLE',
      'BREAKOUT_DOCKER_NOT_READY',
      'BREAKOUT_HARNESS_CREDENTIAL_MISSING',
      'BREAKOUT_RUNNING_CAP_REACHED',
    ]);
  });
});

describe('isBreakoutProvisioningStalled', () => {
  test('returns false outside provisioning', () => {
    for (const lifecycle of ['running', 'stopped', 'failed', 'retired'] as const) {
      expect(isBreakoutProvisioningStalled({ lifecycle, lifecycleUpdatedAt: 0 }, 1_000_000)).toBe(
        false
      );
    }
  });

  test.each([
    ['seeding', 600_000],
    ['pulling_image', 900_000],
    ['starting_container', 180_000],
  ] as const)('%s uses a strict threshold', (step, threshold) => {
    const room = {
      lifecycle: 'provisioning' as const,
      provisioningStep: step,
      lifecycleUpdatedAt: 0,
    };
    expect(isBreakoutProvisioningStalled(room, threshold)).toBe(false);
    expect(isBreakoutProvisioningStalled(room, threshold + 1)).toBe(true);
  });

  test('uses the pending threshold when no stage was reported', () => {
    const room = { lifecycle: 'provisioning' as const, lifecycleUpdatedAt: 0 };
    expect(BREAKOUT_PROVISIONING_STALL_MS.pending).toBe(360_000);
    expect(isBreakoutProvisioningStalled(room, 360_000)).toBe(false);
    expect(isBreakoutProvisioningStalled(room, 360_001)).toBe(true);
  });
});
