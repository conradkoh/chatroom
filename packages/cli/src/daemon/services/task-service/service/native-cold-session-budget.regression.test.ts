/**
 * Regression evidence for the "Run in Chatroom" entry agent stuck in `starting`.
 *
 * The ephemeral run message always carries `startInNewSession: true`
 * (dispatch-ephemeral-run.ts), so a delivery to a session that has already
 * served a turn takes the native cold-session replacement path. That path asks
 * the port for a compound probe + stop + start + wait, yet bounded it with
 * `HARNESS_SESSION_READY_TIMEOUT_MS` (5s). Every other compound stop + start in
 * the daemon uses `AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS` (120s).
 */

import { AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS } from '@workspace/backend/config/reliability.js';
import { describe, expect, test, vi } from 'vitest';

import { ensureColdSessionBeforeNativeInject } from './native-cold-session-before-inject.js';
import type { NativeInjectorDeps } from './native-task-injector.js';
import {
  TaskAssigneeType,
  type AssignedTaskWithContent,
} from '../../../domain/entities/assigned-task.js';
import { createConvexNativeTaskDeliveryGateway } from '../infrastructure/adapters/convex-native-task-delivery-gateway.js';
import { createDaemonAuditPort } from '../infrastructure/adapters/daemon-audit-port.js';

function makeRunTask(): AssignedTaskWithContent {
  return {
    taskId: 'task_run',
    chatroomId: 'room_child',
    status: 'acknowledged',
    assignedTo: 'builder',
    taskContent: 'Raise a PR for the attached backlog item',
    updatedAt: 2_000,
    createdAt: 2_000,
    startInNewSession: true,
    agentConfig: {
      role: 'builder',
      machineId: 'machine_1',
    },
    assignee: {
      type: TaskAssigneeType.Ephemeral,
      ephemeral: {
        agentHarness: 'opencode-sdk',
        model: 'anthropic/claude-sonnet-4',
        workingDir: '/w',
      },
    },
    participant: {
      lastSeenAction: 'native:waiting',
      lastSeenAt: 1_500,
    },
  };
}

function createDeps(runSerializedForAgent: NativeInjectorDeps['runSerializedForAgent']) {
  const backend = { mutation: vi.fn().mockResolvedValue(undefined), query: vi.fn() };
  const logEvent = vi.fn().mockResolvedValue(undefined);
  return {
    sessionId: 'session_1',
    machineId: 'machine_1',
    logEvent,
    backend,
    taskGateway: createConvexNativeTaskDeliveryGateway(backend),
    claimTask: vi.fn(),
    audit: createDaemonAuditPort(logEvent),
    agentMgr: {
      resumeTurnForSlot: vi.fn().mockResolvedValue(undefined),
      isStopRequested: vi.fn(() => false),
      getSlot: vi.fn().mockReturnValue({
        state: 'running',
        pid: 42,
        harnessSessionId: 'sess_live',
        hasServedTurn: true,
      }),
    } as NativeInjectorDeps['agentMgr'],
    runSerializedForAgent,
    configurationService: { get: () => undefined } as never,
  } satisfies NativeInjectorDeps;
}

describe('cold-session replacement budget', () => {
  test('grants the compound lifecycle timeout, not the session-ready timeout', async () => {
    const granted: number[] = [];
    const deps = createDeps(async (_key, options, operation) => {
      granted.push(options.timeoutMs);
      return operation(
        {
          probeStart: async () => ({ ok: true }),
          startAgent: async () => ({ success: true as const }),
          stopAgent: async () => ({ success: true }),
        },
        { signal: new AbortController().signal }
      );
    });

    await ensureColdSessionBeforeNativeInject(makeRunTask(), deps);

    expect(granted).toEqual([AGENT_LIFECYCLE_OPERATION_TIMEOUT_MS]);
  });

  test('a replacement rejected by the port fails the injection without a write', async () => {
    // Faithful port fake: reject when the granted budget elapses before the
    // replacement produces a harness session.
    const deps = createDeps(async (_key, options) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw new Error(`Serialized agent operation timed out after ${options.timeoutMs}ms`);
    });

    await expect(ensureColdSessionBeforeNativeInject(makeRunTask(), deps)).resolves.toBeNull();
    // A null result is what `applyColdSessionIfRequested` converts into the
    // `cold session restart failed` injection failure.
    expect((deps.backend.mutation as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
  });
});
