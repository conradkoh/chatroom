/**
 * Agent entity — unit tests
 *
 * Validates the multi-shape pattern applied to all 7 domain types
 * in agent.ts. Each domain follows the same structure: source tuple,
 * type, enum object, Convex validator, runtime guard.
 */

import { describe, expect, test } from 'vitest';

import {
  AGENT_STOP_REASONS,
  AGENT_HARNESSES,
  AgentHarnessEnum,
  agentHarnessValidator,
  isAgentHarness,
  MAIN_ROOM_EXCLUDED_HARNESSES,
  DIRECT_HARNESS_ONLY_REFUSAL,
  directHarnessOnlyInstalledNotice,
  filterDirectHarnessOnlyHarnesses,
  filterMainRoomHarnesses,
  isMainRoomHarness,
  AGENT_TYPES,
  AgentTypeEnum,
  agentTypeValidator,
  isAgentType,
  MACHINE_COMMAND_TYPES,
  MachineCommandTypeEnum,
  machineCommandTypeValidator,
  isMachineCommandType,
  MACHINE_COMMAND_STATUSES,
  MachineCommandStatusEnum,
  machineCommandStatusValidator,
  isMachineCommandStatus,
  AGENT_START_REASONS,
  AgentStartReasonCode,
  agentStartReasonValidator,
  isAgentStartReason,
  isUserExplicitStart,
  isExplicitDaemonStart,
  isAutonomousDaemonWake,
  DaemonStartReasonCode,
  MODEL_SOURCES,
  ModelSourceEnum,
  modelSourceValidator,
  isModelSource,
} from './agent';
import type { AgentProcessStartReason } from './agent';

const autonomousDaemonWakeCases = [
  [AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE, true],
  [AgentStartReasonCode.PLATFORM_TASK_MONITOR_NUDGE, true],
  [AgentStartReasonCode.USER_START, false],
  [AgentStartReasonCode.USER_RESTART, false],
  [AgentStartReasonCode.USER_MANUAL_SPAWN, false],
  [AgentStartReasonCode.PLATFORM_TASK_START_IN_NEW_SESSION, false],
  [AgentStartReasonCode.PLATFORM_TEAM_SWITCH, false],
  [DaemonStartReasonCode.RESPAWN, false],
] as const satisfies readonly (readonly [AgentProcessStartReason, boolean])[];

describe('agent reason predicates', () => {
  test('canonical start reason codes preserve wire values', () => {
    expect(AgentStartReasonCode.USER_START).toBe('user.start');
    expect(AgentStartReasonCode.PLATFORM_PENDING_TASK_WAKE).toBe('platform.pending_task_wake');
    expect(AgentStartReasonCode.PLATFORM_AUTO_RESTART_ON_NEW_CONTEXT).toBe(
      'platform.auto_restart_on_new_context'
    );
  });

  test('daemon-local start reason codes stay outside backend start vocabulary', () => {
    expect(DaemonStartReasonCode.RESPAWN).toBe('daemon.respawn');
    expect(isAgentStartReason(DaemonStartReasonCode.RESPAWN)).toBe(false);
    expect(isExplicitDaemonStart(DaemonStartReasonCode.RESPAWN)).toBe(true);
  });

  test('isUserExplicitStart accepts user.start and user.restart only', () => {
    expect(isUserExplicitStart('user.start')).toBe(true);
    expect(isUserExplicitStart('user.restart')).toBe(true);
    expect(isUserExplicitStart('user.manual_spawn')).toBe(false);
  });

  test('isExplicitDaemonStart accepts user starts and controlled replacements only', () => {
    expect(isExplicitDaemonStart('user.start')).toBe(true);
    expect(isExplicitDaemonStart('user.restart')).toBe(true);
    expect(isExplicitDaemonStart('user.manual_spawn')).toBe(true);
    expect(isExplicitDaemonStart('platform.task_monitor_nudge')).toBe(false);
    expect(isExplicitDaemonStart('platform.pending_task_wake')).toBe(false);
    expect(isExplicitDaemonStart('platform.task_start_in_new_session')).toBe(true);
    expect(isExplicitDaemonStart('daemon.respawn')).toBe(true);
  });

  test.each(autonomousDaemonWakeCases)(
    'isAutonomousDaemonWake classifies %s as %s',
    (reason, expected) => {
      expect(isAutonomousDaemonWake(reason)).toBe(expected);
    }
  );

  test('autonomous wake reason requires a known start code', () => {
    // @ts-expect-error unknown.reason is not an AgentProcessStartReason
    expect(isAutonomousDaemonWake('unknown.reason')).toBe(false);
  });
});

describe('agent stop reasons', () => {
  test('includes platform.ephemeral_task_complete', () => {
    expect(AGENT_STOP_REASONS).toContain('platform.ephemeral_task_complete');
  });
});

describe('main-room harness exclusion', () => {
  test('lists only deepseek-sdk as excluded', () => {
    expect([...MAIN_ROOM_EXCLUDED_HARNESSES]).toEqual(['deepseek-sdk']);
  });

  test('isMainRoomHarness is false for deepseek-sdk and true for the six existing harnesses', () => {
    expect(isMainRoomHarness('deepseek-sdk')).toBe(false);
    for (const harness of AGENT_HARNESSES.filter((h) => h !== 'deepseek-sdk')) {
      expect(isMainRoomHarness(harness)).toBe(true);
    }
  });

  test('filterMainRoomHarnesses removes deepseek-sdk and keeps input order', () => {
    expect(filterMainRoomHarnesses(['claude-sdk', 'deepseek-sdk', 'pi-sdk'])).toEqual([
      'claude-sdk',
      'pi-sdk',
    ]);
    expect(filterMainRoomHarnesses(['deepseek-sdk'])).toEqual([]);
  });

  test('keeps the exact direct-harness-only refusal text', () => {
    expect(DIRECT_HARNESS_ONLY_REFUSAL).toBe(
      'DeepSeek (SDK) is available for direct-harness sessions only. Main-room agents are not supported.'
    );
  });

  test('filterDirectHarnessOnlyHarnesses keeps only the excluded harnesses in input order', () => {
    expect(filterDirectHarnessOnlyHarnesses(['cursor-sdk', 'deepseek-sdk', 'pi-sdk'])).toEqual([
      'deepseek-sdk',
    ]);
  });

  test('filterDirectHarnessOnlyHarnesses returns an empty list when no excluded harness is reported', () => {
    expect(filterDirectHarnessOnlyHarnesses(['cursor-sdk'])).toEqual([]);
    expect(filterDirectHarnessOnlyHarnesses([])).toEqual([]);
  });

  test('directHarnessOnlyInstalledNotice names one harness on this machine', () => {
    expect(directHarnessOnlyInstalledNotice(['DeepSeek (SDK)'])).toBe(
      'DeepSeek (SDK) is installed on this machine and is available for direct-harness sessions only.'
    );
  });

  test('directHarnessOnlyInstalledNotice names one harness on a named machine', () => {
    expect(directHarnessOnlyInstalledNotice(['DeepSeek (SDK)'], 'dev-mac')).toBe(
      'DeepSeek (SDK) is installed on dev-mac and is available for direct-harness sessions only.'
    );
  });

  test('directHarnessOnlyInstalledNotice uses are for more than one harness', () => {
    expect(directHarnessOnlyInstalledNotice(['A (SDK)', 'B (SDK)'])).toBe(
      'A (SDK), B (SDK) are installed on this machine and are available for direct-harness sessions only.'
    );
  });

  test('directHarnessOnlyInstalledNotice returns null when no harness is named', () => {
    expect(directHarnessOnlyInstalledNotice([])).toBeNull();
  });
});

// ─── Helper: parameterized domain test ──────────────────────────────────────

interface DomainSpec {
  label: string;
  values: readonly string[];
  enumObj: Record<string, string>;

  validator: any;
  guard: (value: unknown) => boolean;
}

const domains: DomainSpec[] = [
  {
    label: 'AgentHarness',
    values: AGENT_HARNESSES,
    enumObj: AgentHarnessEnum,
    validator: agentHarnessValidator,
    guard: isAgentHarness,
  },
  {
    label: 'AgentType',
    values: AGENT_TYPES,
    enumObj: AgentTypeEnum,
    validator: agentTypeValidator,
    guard: isAgentType,
  },
  {
    label: 'MachineCommandType',
    values: MACHINE_COMMAND_TYPES,
    enumObj: MachineCommandTypeEnum,
    validator: machineCommandTypeValidator,
    guard: isMachineCommandType,
  },
  {
    label: 'MachineCommandStatus',
    values: MACHINE_COMMAND_STATUSES,
    enumObj: MachineCommandStatusEnum,
    validator: machineCommandStatusValidator,
    guard: isMachineCommandStatus,
  },
  {
    label: 'AgentStartReason',
    values: AGENT_START_REASONS,
    enumObj: Object.fromEntries(AGENT_START_REASONS.map((reason) => [reason, reason])),
    validator: agentStartReasonValidator,
    guard: isAgentStartReason,
  },
  {
    label: 'ModelSource',
    values: MODEL_SOURCES,
    enumObj: ModelSourceEnum,
    validator: modelSourceValidator,
    guard: isModelSource,
  },
];

describe.each(domains)('$label', ({ label: _label, values, enumObj, validator, guard }) => {
  test('enum has entries for each value', () => {
    for (const v of values) {
      expect(enumObj[v]).toBe(v);
    }
    expect(Object.keys(enumObj)).toHaveLength(values.length);
  });

  test('guard accepts known values', () => {
    for (const v of values) {
      expect(guard(v)).toBe(true);
    }
  });

  test('guard rejects unknown values', () => {
    expect(guard('nonexistent')).toBe(false);
    expect(guard('')).toBe(false);
  });

  test('validator.members stays in sync with source values', () => {
    const members = (validator.members as readonly { value: string }[])
      .map((m) => m.value)
      .slice()
      .sort();
    const source = [...values].slice().sort();
    expect(members).toEqual(source);
  });
});
