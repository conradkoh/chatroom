import { describe, expect, it, vi } from 'vitest';

import {
  commitHandoff,
  type CommitHandoffDeps,
  type CommitHandoffPayload,
  type CommitHandoffResult,
  type HandoffRequest,
  type HandoffWakeOutcome,
  type SenderAgentSnapshot,
  type StagedTargetDelivery,
} from './commit-handoff.js';
import type { AssignedTask, AssignedTaskWithContent } from '../entities/assigned-task.js';

interface TestSnapshot {
  readonly task: AssignedTask;
  readonly prompt: { readonly fullCliOutput: string };
  readonly stagedAt: number;
}

const request: HandoffRequest = {
  sessionId: 'session-1',
  chatroomId: 'room-1',
  senderRole: 'planner',
  content: 'handoff content',
  targetRole: 'builder',
};

const nextTask: AssignedTaskWithContent = {
  taskId: 'task-next',
  chatroomId: 'room-1',
  status: 'pending',
  assignedTo: 'builder',
  updatedAt: 2,
  createdAt: 1,
  agentConfig: { role: 'builder', machineId: 'machine-1' },
  taskContent: 'next task body',
};

const senderSnapshot: SenderAgentSnapshot = { harness: 'claude-sdk', model: 'm' };

function stagedDelivery(): StagedTargetDelivery<TestSnapshot> {
  return {
    chatroomId: 'room-1',
    role: 'builder',
    taskId: 'task-next',
    snapshot: { task: nextTask, prompt: { fullCliOutput: 'STAGED PROMPT' }, stagedAt: 1 },
  };
}

function createDeps(
  result: CommitHandoffResult = { success: true, newTaskId: null },
  overrides: {
    commitBackend?: (args: CommitHandoffPayload) => Promise<CommitHandoffResult>;
    resolveSenderAgent?: (chatroomId: string, role: string) => SenderAgentSnapshot | undefined;
    validateTargetDelivery?: (
      raw: unknown,
      expected: {
        chatroomId: string;
        targetRole: string;
        machineId: string;
        expectedTaskId: string | null;
      }
    ) => StagedTargetDelivery<TestSnapshot> | undefined;
    localHandoffWake?: boolean;
    notifyHandoffCommitted?: (args: { task: AssignedTask }) => Promise<HandoffWakeOutcome>;
    recordHandoffOutcome?: CommitHandoffDeps<
      TestSnapshot,
      CommitHandoffResult
    >['taskService']['recordHandoffOutcome'];
    completeActiveTasksForRole?: (args: { chatroomId: string; role: string }) => readonly string[];
  } = {}
) {
  const events: string[] = [];
  const logs: string[] = [];
  const committed: CommitHandoffPayload[] = [];
  const commitBackend = vi.fn(
    overrides.commitBackend ??
      (async (args: CommitHandoffPayload): Promise<CommitHandoffResult> => {
        events.push('backend');
        committed.push(args);
        return result;
      })
  );
  const loadAssignedTaskForAction = vi.fn(async () => {
    events.push('load');
    return { kind: 'found' as const, task: nextTask };
  });
  const recordHandoffOutcome = vi.fn(
    overrides.recordHandoffOutcome ??
      (async () => {
        events.push('task-service');
      })
  );
  const completeActiveTasksForRole = vi.fn(
    overrides.completeActiveTasksForRole ??
      (() => {
        events.push('complete');
        return ['task-before'];
      })
  );
  const notifyHandoffCommitted = vi.fn(
    overrides.notifyHandoffCommitted ??
      (async (args: { task: AssignedTask }): Promise<HandoffWakeOutcome> => {
        events.push('local-wake');
        return { status: 'delivered', deliveredTaskIds: [args.task.taskId] };
      })
  );
  const listTasksForRole = vi.fn((): readonly AssignedTask[] => [
    {
      taskId: 'task-before',
      chatroomId: 'room-1',
      status: 'in_progress',
      assignedTo: 'planner',
      updatedAt: 2,
      createdAt: 1,
      agentConfig: { role: 'planner', machineId: 'machine-1' },
    },
  ]);
  const put = vi.fn();
  const deps: CommitHandoffDeps<TestSnapshot, CommitHandoffResult> = {
    machineId: 'machine-1',
    convexUrl: 'http://dev.test:3210',
    ...(overrides.localHandoffWake !== undefined
      ? { localHandoffWake: overrides.localHandoffWake }
      : {}),
    commitBackend,
    resolveSenderAgent: overrides.resolveSenderAgent ?? (() => undefined),
    validateTargetDelivery: overrides.validateTargetDelivery ?? (() => undefined),
    snapshots: { put },
    taskService: {
      listTasksForRole,
      loadAssignedTaskForAction,
      completeActiveTasksForRole,
      recordHandoffOutcome,
      notifyHandoffCommitted,
    },
    writeLog: (line) => logs.push(line),
  };
  return {
    deps,
    events,
    logs,
    committed,
    commitBackend,
    loadAssignedTaskForAction,
    completeActiveTasksForRole,
    recordHandoffOutcome,
    notifyHandoffCommitted,
    put,
  };
}

describe('commitHandoff', () => {
  it('commits the daemon-owned payload and logs the request and result', async () => {
    const { deps, committed, logs, events } = createDeps({ success: true, newTaskId: null });

    await commitHandoff(deps, request);

    expect(committed[0]).toMatchObject({
      sessionId: 'session-1',
      chatroomId: 'room-1',
      senderRole: 'planner',
      targetRole: 'builder',
      hasActiveSenderWork: true,
      includeTargetDelivery: true,
      convexUrl: 'http://dev.test:3210',
    });
    expect(events).toEqual(['backend', 'complete', 'task-service']);
    expect(logs).toEqual([
      'request handoff chatroom=room-1 role=planner',
      'backend result success=true',
      'completed tasks=task-before chatroom=room-1 role=planner',
      'task-service updated chatroom=room-1 role=planner',
    ]);
  });

  it('returns the completed task ids from the local completion', async () => {
    const { deps, completeActiveTasksForRole } = createDeps({
      success: true,
      newTaskId: null,
    });

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({
      success: true,
      completedTaskIds: ['task-before'],
    });
    expect(completeActiveTasksForRole).toHaveBeenCalledWith({
      chatroomId: 'room-1',
      role: 'planner',
    });
  });

  it('sends hasActiveSenderWork false and completes nothing when the sender holds no active task', async () => {
    const { deps, committed, completeActiveTasksForRole, events } = createDeps(
      { success: true, newTaskId: null },
      { completeActiveTasksForRole: () => [] }
    );
    deps.taskService.listTasksForRole = () => [];

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({
      success: true,
      completedTaskIds: [],
    });
    expect(committed[0]).toMatchObject({ hasActiveSenderWork: false });
    expect(completeActiveTasksForRole).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['backend', 'task-service']);
  });

  it('keeps the committed handoff when the local completion throws', async () => {
    const { deps, logs } = createDeps(
      { success: true, newTaskId: null },
      {
        completeActiveTasksForRole: () => {
          throw new Error('sqlite busy');
        },
      }
    );

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({
      success: true,
      completedTaskIds: [],
    });
    expect(logs).toContain(
      'local completion failure chatroom=room-1 role=planner error=sqlite busy'
    );
  });

  it('drops client-supplied daemon-owned fields before the commit', async () => {
    const { deps, committed } = createDeps({ success: true, newTaskId: null });

    await commitHandoff(deps, {
      ...request,
      senderAgent: { harness: 'opencode-sdk', model: 'spoofed' },
      includeTargetDelivery: false,
      convexUrl: 'http://attacker.test:3210',
      targetDelivery: { task: { taskId: 'task-forged' } },
    } as never);

    expect(committed[0]).toMatchObject({
      includeTargetDelivery: true,
      convexUrl: 'http://dev.test:3210',
    });
    expect(committed[0]).not.toHaveProperty('targetDelivery');
    expect(committed[0]).not.toHaveProperty('senderAgent');
  });

  it('sends the resolved sender agent snapshot', async () => {
    const { deps, committed } = createDeps(
      { success: true, newTaskId: null },
      {
        resolveSenderAgent: () => senderSnapshot,
      }
    );

    await commitHandoff(deps, request);

    expect(committed[0]).toMatchObject({ senderAgent: senderSnapshot });
  });

  it('continues without a snapshot when the sender resolver throws', async () => {
    const { deps, committed, logs } = createDeps(
      { success: true, newTaskId: null },
      {
        resolveSenderAgent: () => {
          throw new Error('resolver down');
        },
      }
    );

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({ success: true });

    expect(committed[0]).not.toHaveProperty('senderAgent');
    expect(logs).toContain(
      'sender-agent unavailable chatroom=room-1 role=planner error=resolver down'
    );
  });

  it('drops each rejected additive field in turn and logs the fallback', async () => {
    const rejection = (field: string) =>
      new Error(
        `ArgumentValidationError: Object contains extra field \`${field}\` that is not in the validator.`
      );
    const commitBackend = vi
      .fn()
      .mockRejectedValueOnce(rejection('senderAgent'))
      .mockRejectedValueOnce(rejection('includeTargetDelivery'))
      .mockRejectedValueOnce(rejection('convexUrl'))
      .mockRejectedValueOnce(rejection('hasActiveSenderWork'))
      .mockResolvedValueOnce({ success: true, newTaskId: null });
    const { deps, logs } = createDeps(
      { success: true },
      { commitBackend, resolveSenderAgent: () => senderSnapshot }
    );

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({ success: true });

    expect(commitBackend).toHaveBeenCalledTimes(5);
    expect(commitBackend.mock.calls[0]?.[0]).toMatchObject({
      senderAgent: senderSnapshot,
      includeTargetDelivery: true,
      convexUrl: 'http://dev.test:3210',
      hasActiveSenderWork: true,
    });
    expect(commitBackend.mock.calls[1]?.[0]).not.toHaveProperty('senderAgent');
    expect(commitBackend.mock.calls[1]?.[0]).toMatchObject({ includeTargetDelivery: true });
    expect(commitBackend.mock.calls[2]?.[0]).not.toHaveProperty('includeTargetDelivery');
    expect(commitBackend.mock.calls[2]?.[0]).toMatchObject({ convexUrl: 'http://dev.test:3210' });
    expect(commitBackend.mock.calls[3]?.[0]).not.toHaveProperty('convexUrl');
    expect(commitBackend.mock.calls[3]?.[0]).toMatchObject({ hasActiveSenderWork: true });
    expect(commitBackend.mock.calls[4]?.[0]).not.toHaveProperty('hasActiveSenderWork');
    expect(logs).toContain(
      `sender-agent fallback chatroom=room-1 role=planner error=${rejection('senderAgent').message}`
    );
    expect(logs).toContain(
      `target-delivery fallback chatroom=room-1 role=planner error=${rejection('includeTargetDelivery').message}`
    );
    expect(logs).toContain(
      `convex-url fallback chatroom=room-1 role=planner error=${rejection('convexUrl').message}`
    );
    expect(logs).toContain(
      `active-sender-work fallback chatroom=room-1 role=planner error=${rejection('hasActiveSenderWork').message}`
    );
  });

  it('logs and rethrows a backend failure it cannot retry', async () => {
    const failure = new Error('backend unavailable');
    const { deps, logs, events } = createDeps(
      { success: true },
      { commitBackend: async () => Promise.reject(failure) }
    );

    await expect(commitHandoff(deps, request)).rejects.toBe(failure);

    expect(events).toEqual([]);
    expect(logs).toEqual([
      'request handoff chatroom=room-1 role=planner',
      'backend failure=backend unavailable',
    ]);
  });

  it('skips the post-commit sync when the backend reports failure', async () => {
    const { deps, recordHandoffOutcome, loadAssignedTaskForAction, completeActiveTasksForRole } =
      createDeps({
        success: false,
      });

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({
      success: false,
      completedTaskIds: [],
    });

    expect(recordHandoffOutcome).not.toHaveBeenCalled();
    expect(completeActiveTasksForRole).not.toHaveBeenCalled();
    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
  });

  it('stages a validated target delivery without loading the task from the backend', async () => {
    const targetDelivery = { any: 'payload' };
    const { deps, events, committed, put, recordHandoffOutcome } = createDeps(
      { success: true, newTaskId: 'task-next', targetDelivery },
      {
        validateTargetDelivery: (raw) => (raw === targetDelivery ? stagedDelivery() : undefined),
      }
    );

    await commitHandoff(deps, request);

    expect(events).toEqual(['backend', 'complete', 'task-service']);
    expect(put).toHaveBeenCalledWith(stagedDelivery());
    expect(recordHandoffOutcome).toHaveBeenCalledWith(
      expect.objectContaining({
        chatroomId: 'room-1',
        role: 'planner',
        targetRole: 'builder',
        taskIds: ['task-before'],
        nextTask,
      })
    );
    expect(committed[0]).toMatchObject({ includeTargetDelivery: true });
  });

  it('loads the handoff task when no target delivery is staged', async () => {
    const { deps, events, put, recordHandoffOutcome } = createDeps({
      success: true,
      newTaskId: 'task-next',
    });

    await commitHandoff(deps, request);

    expect(events).toEqual(['backend', 'complete', 'load', 'task-service']);
    expect(put).not.toHaveBeenCalled();
    expect(recordHandoffOutcome).toHaveBeenCalledWith(expect.objectContaining({ nextTask }));
  });

  it('skips the task load for a user target and logs no adopted task', async () => {
    const { deps, logs, loadAssignedTaskForAction } = createDeps({
      success: true,
      newTaskId: 'task-next',
    });

    await commitHandoff(deps, { ...request, targetRole: 'user' });

    expect(loadAssignedTaskForAction).not.toHaveBeenCalled();
    expect(logs).toContain('task-service updated chatroom=room-1 role=planner');
  });

  it('skips the local wake when the flag is off', async () => {
    const { deps, notifyHandoffCommitted, events } = createDeps(
      { success: true, newTaskId: 'task-next' },
      { validateTargetDelivery: () => stagedDelivery() }
    );

    await commitHandoff(deps, request);

    expect(events).toEqual(['backend', 'complete', 'task-service']);
    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
  });

  it('wakes the local target role in the background after a staged handoff', async () => {
    let releaseWake!: () => void;
    const { deps, logs, events } = createDeps(
      { success: true, newTaskId: 'task-next' },
      {
        localHandoffWake: true,
        validateTargetDelivery: () => stagedDelivery(),
        notifyHandoffCommitted: () =>
          new Promise<HandoffWakeOutcome>((resolve) => {
            releaseWake = () => resolve({ status: 'delivered', deliveredTaskIds: ['task-next'] });
          }),
      }
    );

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({ success: true });

    expect(events).toEqual(['backend', 'complete', 'task-service']);
    expect(logs.some((line) => line.includes('local-wake delivered='))).toBe(false);
    releaseWake();
    await vi.waitFor(() =>
      expect(logs).toContain(
        'local-wake delivered=task-next chatroom=room-1 role=builder task=task-next'
      )
    );
  });

  it('logs a skipped local wake without claiming delivery', async () => {
    const { deps, logs } = createDeps(
      { success: true, newTaskId: 'task-next' },
      {
        localHandoffWake: true,
        validateTargetDelivery: () => stagedDelivery(),
        notifyHandoffCommitted: async () => ({ status: 'skipped', reason: 'role_not_active' }),
      }
    );

    await commitHandoff(deps, request);

    await vi.waitFor(() =>
      expect(logs).toContain(
        'local-wake skipped=role_not_active chatroom=room-1 role=builder task=task-next'
      )
    );
  });

  it('keeps the handoff successful when the local wake fails', async () => {
    const { deps, logs, recordHandoffOutcome } = createDeps(
      { success: true, newTaskId: 'task-next' },
      {
        localHandoffWake: true,
        validateTargetDelivery: () => stagedDelivery(),
        notifyHandoffCommitted: async () => {
          throw new Error('listener failed');
        },
      }
    );

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({ success: true });

    expect(recordHandoffOutcome).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(logs).toContain(
        'local-wake failure chatroom=room-1 role=builder error=listener failed'
      )
    );
  });

  it('cleans up the sender outcome when the post-commit sync fails', async () => {
    const recordHandoffOutcome = vi
      .fn()
      .mockRejectedValueOnce(new Error('sqlite unavailable'))
      .mockResolvedValueOnce(undefined);
    const { deps, logs, notifyHandoffCommitted } = createDeps(
      { success: true, newTaskId: 'task-next' },
      {
        localHandoffWake: true,
        validateTargetDelivery: () => stagedDelivery(),
        recordHandoffOutcome,
      }
    );

    await expect(commitHandoff(deps, request)).resolves.toMatchObject({ success: true });

    expect(notifyHandoffCommitted).not.toHaveBeenCalled();
    expect(recordHandoffOutcome).toHaveBeenCalledTimes(2);
    expect(recordHandoffOutcome).toHaveBeenLastCalledWith({
      chatroomId: 'room-1',
      role: 'planner',
      targetRole: 'builder',
    });
    expect(logs).toContain('post-commit sync failure chatroom=room-1 error=sqlite unavailable');
  });
});
