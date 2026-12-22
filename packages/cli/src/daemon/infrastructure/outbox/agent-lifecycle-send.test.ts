import { describe, expect, it, vi } from 'vitest';

import { createAgentLifecycleSend } from './agent-lifecycle-send.js';
import { api, type Id } from '../../../api.js';
import type {
  AgentLifecycleFact,
  DecodedAgentLifecycleFact,
} from '../../domain/entities/agent-lifecycle-fact.js';

const snapshotId = 'snapshot-send' as Id<'chatroom_agentLastSentLaunchRequests'>;
const workspaceId = 'workspace-send' as Id<'chatroom_workspaces'>;
const taskId = 'task-send' as Id<'chatroom_tasks'>;

describe('createAgentLifecycleSend', () => {
  it('sends a current spawn with its exact configuration, binding and order', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true, skipped: false });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'spawned',
      chatroomId: 'room',
      role: 'builder',
      pid: 42,
      configuration: {
        agentHarness: 'cursor-sdk',
        model: 'composer-1',
        workingDir: '/workspace/current',
        binding: {
          snapshotId,
          requestId: 'request-current',
          workspaceId,
        },
      },
      reason: 'user.start',
      harnessSessionId: 'harness-session',
      revisionKey: 'spawned:current',
      emittedAt: 123,
    } satisfies AgentLifecycleFact;
    const outboxOrder = { journalId: 'test-journal', sequence: 17 };

    const result = await createAgentLifecycleSend(session)(fact, outboxOrder);

    expect(mutation).toHaveBeenCalledWith(api.machines.projectAgentLifecycleFact, {
      sessionId: 'session',
      machineId: 'machine',
      fact,
      outboxOrder,
    });
    expect(result).toEqual({ success: true, skipped: false });
  });

  it('sends a legacy spawn with its top-level model and original order', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'spawned',
      chatroomId: 'room',
      role: 'builder',
      pid: 7,
      model: 'gpt-4',
      revisionKey: 'spawned:legacy',
      emittedAt: 55,
    } satisfies DecodedAgentLifecycleFact;
    const outboxOrder = { journalId: 'legacy-journal', sequence: 4 };

    await createAgentLifecycleSend(session)(fact, outboxOrder);

    expect(mutation).toHaveBeenCalledWith(api.machines.projectAgentLifecycleFact, {
      sessionId: 'session',
      machineId: 'machine',
      fact,
      outboxOrder,
    });
  });

  it('sends a marked shutdown completion with its reported stopped targets', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'command-1',
      stopProof: 'verified-targets',
      stoppedTargets: [{ role: 'builder', workingDir: '/tmp/test' }, { role: 'reviewer' }],
      revisionKey: 'shutdown:command-1',
      emittedAt: 3_000,
    } satisfies AgentLifecycleFact;

    await createAgentLifecycleSend(session)(fact);

    const sent = mutation.mock.calls[0]?.[1] as {
      fact: { stoppedTargets?: Record<string, unknown>[] };
    };
    expect(sent.fact).toEqual({
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'command-1',
      stopProof: 'verified-targets',
      stoppedTargets: [{ role: 'builder', workingDir: '/tmp/test' }, { role: 'reviewer' }],
      revisionKey: 'shutdown:command-1',
      emittedAt: 3_000,
    });
    expect(sent.fact.stoppedTargets?.[1]).not.toHaveProperty('workingDir');
  });

  it('omits stoppedTargets when a shutdown completion reports no scope', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'command-1',
      revisionKey: 'shutdown:command-1',
      emittedAt: 3_000,
    } satisfies AgentLifecycleFact;

    await createAgentLifecycleSend(session)(fact);

    const sent = mutation.mock.calls[0]?.[1] as { fact: Record<string, unknown> };
    expect(sent.fact).not.toHaveProperty('stoppedTargets');
  });

  it('sends non-activity facts through projectAgentLifecycleFact', async () => {
    const mutation = vi.fn().mockResolvedValue({ skipped: false });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = { kind: 'cleared_all_pids', revisionKey: 'clear:1', emittedAt: 1 } as const;
    await createAgentLifecycleSend(session)(fact);
    expect(mutation).toHaveBeenCalledWith(api.machines.projectAgentLifecycleFact, {
      sessionId: 'session',
      machineId: 'machine',
      fact,
    });
  });

  it('sends activity facts through the cheap heartbeat mutation', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'activity',
      chatroomId: 'room',
      role: 'builder',
      action: 'heartbeat',
      revisionKey: 'activity:1',
      emittedAt: 1,
    } as const;
    await createAgentLifecycleSend(session)(fact);
    expect(mutation).toHaveBeenCalledWith(api.machines.recordAgentActivityHeartbeat, {
      sessionId: 'session',
      machineId: 'machine',
      fact,
    });
  });

  it('sends a task_read fact with branded task id and causal order', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'task_read',
      chatroomId: 'room',
      role: 'builder',
      taskId: 'task-send',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 10_000,
      reason: 'turn_progress',
      revisionKey: 'task_read:task-send:acknowledged:10000',
      emittedAt: 11_000,
    } satisfies AgentLifecycleFact;
    const outboxOrder = { journalId: 'task-read-journal', sequence: 31 };

    await createAgentLifecycleSend(session)(fact, outboxOrder);

    expect(mutation).toHaveBeenCalledWith(api.machines.projectAgentLifecycleFact, {
      sessionId: 'session',
      machineId: 'machine',
      fact: {
        kind: 'task_read',
        chatroomId: 'room',
        role: 'builder',
        taskId,
        expectedStatus: 'acknowledged',
        expectedUpdatedAt: 10_000,
        reason: 'turn_progress',
        revisionKey: 'task_read:task-send:acknowledged:10000',
        emittedAt: 11_000,
      },
      outboxOrder,
    });
  });

  it('omits an absent task_read reason', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'task_read',
      chatroomId: 'room',
      role: 'builder',
      taskId: 'task-send',
      expectedStatus: 'pending',
      expectedUpdatedAt: 9_000,
      revisionKey: 'task_read:task-send:pending:9000',
      emittedAt: 11_000,
    } satisfies AgentLifecycleFact;

    await createAgentLifecycleSend(session)(fact);

    expect(mutation).toHaveBeenCalledWith(api.machines.projectAgentLifecycleFact, {
      sessionId: 'session',
      machineId: 'machine',
      fact,
    });
  });

  it('forwards the activity task brand and causal order', async () => {
    const mutation = vi.fn().mockResolvedValue({ success: true });
    const session = { sessionId: 'session', machineId: 'machine', backend: { mutation } } as never;
    const fact = {
      kind: 'activity',
      chatroomId: 'room',
      role: 'builder',
      action: 'native:task-injected',
      taskId,
      revisionKey: 'activity:task',
      emittedAt: 9,
    } satisfies AgentLifecycleFact;
    const outboxOrder = { journalId: 'test-journal', sequence: 23 };

    await createAgentLifecycleSend(session)(fact, outboxOrder);

    expect(mutation).toHaveBeenCalledWith(api.machines.recordAgentActivityHeartbeat, {
      sessionId: 'session',
      machineId: 'machine',
      fact: { ...fact, chatroomId: 'room', taskId },
      outboxOrder,
    });
  });
});
