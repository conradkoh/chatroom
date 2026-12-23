import { describe, expect, it } from 'vitest';

import { normalizeAgentLifecycleFact } from './agent-lifecycle-fact-schema.js';
import { buildTaskReadLifecycleFact } from '../../domain/entities/agent-lifecycle-fact.js';

/** A complete, valid current spawn payload; tests clone and mutate it. */
function currentSpawn() {
  return {
    kind: 'spawned',
    chatroomId: 'room',
    role: 'builder',
    pid: 42,
    configuration: {
      agentHarness: 'opencode-sdk',
      model: 'claude-sonnet-4',
      workingDir: '/workspace/app',
      binding: {
        snapshotId: 'snapshot-1',
        requestId: 'request-7',
        workspaceId: 'workspace-3',
      },
    },
    revisionKey: 'spawned:current',
    emittedAt: 5_000,
  };
}

describe('agent lifecycle fact decode', () => {
  it('normalizeAgentLifecycleFact strips legacy audit fields from exited facts', () => {
    const fact = normalizeAgentLifecycleFact({
      kind: 'exited',
      sessionId: 'sess',
      machineId: 'machine',
      chatroomId: 'room',
      role: 'planner',
      pid: 0,
      stopReason: 'user.stop',
      revisionKey: 'exited:legacy',
      emittedAt: 2_000,
    });
    expect(fact).toEqual({
      kind: 'exited',
      chatroomId: 'room',
      role: 'planner',
      pid: 0,
      stopReason: 'user.stop',
      revisionKey: 'exited:legacy',
      emittedAt: 2_000,
    });
  });

  it('accepts the chatroom_shutdown_complete fact the backend acknowledges', () => {
    const raw = {
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'command-1',
      revisionKey: 'shutdown:command-1',
      emittedAt: 3_000,
    };
    expect(normalizeAgentLifecycleFact(raw)).toEqual(raw);
  });

  it('accepts a marked shutdown completion that reports its stopped targets', () => {
    const raw = {
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'command-1',
      stopProof: 'verified-targets',
      stoppedTargets: [{ role: 'builder', workingDir: '/tmp/test' }, { role: 'reviewer' }],
      revisionKey: 'shutdown:command-1',
      emittedAt: 3_000,
    };
    expect(normalizeAgentLifecycleFact(raw)).toEqual(raw);
  });

  it.each([
    {
      label: 'an unknown field on a stopped target',
      stoppedTargets: [{ role: 'builder', pid: 42 }],
    },
    { label: 'a non-string stopped target role', stoppedTargets: [{ role: 42 }] },
  ])('rejects a marked shutdown completion with $label', ({ stoppedTargets }) => {
    const raw = {
      kind: 'chatroom_shutdown_complete',
      chatroomId: 'room',
      commandId: 'command-1',
      stopProof: 'verified-targets',
      stoppedTargets,
      revisionKey: 'shutdown:command-1',
      emittedAt: 3_000,
    };
    expect(() => normalizeAgentLifecycleFact(raw)).toThrow();
  });

  it('accepts an exited fact with pid 0 for a no-process stop', () => {
    const raw = {
      kind: 'exited',
      chatroomId: 'room',
      role: 'builder',
      pid: 0,
      stopReason: 'user.stop',
      revisionKey: 'exited:chatroomId=room:role=builder:pid=0:emittedAt=4000',
      emittedAt: 4_000,
    };
    expect(normalizeAgentLifecycleFact(raw)).toEqual(raw);
  });

  it('accepts an explicit current spawn payload with its complete binding', () => {
    const raw = currentSpawn();
    expect(normalizeAgentLifecycleFact(raw)).toEqual(raw);
  });

  it('accepts a current spawn without a model and an explicitly unscoped binding', () => {
    const raw = currentSpawn();
    const { model: _model, ...configuration } = raw.configuration;
    const payload = {
      ...raw,
      configuration: {
        ...configuration,
        binding: { ...raw.configuration.binding, workspaceId: null },
      },
    };
    expect(normalizeAgentLifecycleFact(payload)).toEqual(payload);
  });

  it('accepts a task_read payload with and without an explicit reason', () => {
    const withReason = buildTaskReadLifecycleFact({
      chatroomId: 'room',
      role: 'builder',
      taskId: 'task-1',
      expectedStatus: 'pending',
      expectedUpdatedAt: 2_000,
      reason: 'discrepancy',
      emittedAt: 6_000,
    });
    expect(normalizeAgentLifecycleFact(withReason)).toEqual(withReason);
    const { reason: _reason, ...withoutReason } = withReason;
    expect(normalizeAgentLifecycleFact(withoutReason)).toEqual(withoutReason);
  });

  it.each([
    {
      label: 'missing expectedUpdatedAt',
      mutate: (raw: Record<string, unknown>) => {
        const { expectedUpdatedAt: _expectedUpdatedAt, ...rest } = raw;
        return rest;
      },
    },
    {
      label: 'missing revisionKey',
      mutate: (raw: Record<string, unknown>) => {
        const { revisionKey: _revisionKey, ...rest } = raw;
        return rest;
      },
    },
    {
      label: 'missing emittedAt',
      mutate: (raw: Record<string, unknown>) => {
        const { emittedAt: _emittedAt, ...rest } = raw;
        return rest;
      },
    },
    {
      label: 'unsupported expectedStatus',
      mutate: (raw: Record<string, unknown>) => ({ ...raw, expectedStatus: 'in_progress' }),
    },
    {
      label: 'unknown kind',
      mutate: (raw: Record<string, unknown>) => ({ ...raw, kind: 'task_unknown' }),
    },
  ])('rejects a task_read payload with $label', ({ mutate }) => {
    const raw = buildTaskReadLifecycleFact({
      chatroomId: 'room',
      role: 'builder',
      taskId: 'task-1',
      expectedStatus: 'acknowledged',
      expectedUpdatedAt: 1_000,
      reason: 'turn_progress',
      emittedAt: 5_000,
    });
    expect(() => normalizeAgentLifecycleFact(mutate({ ...raw }))).toThrow();
  });

  it('accepts a legacy spawn with a top-level model and no configuration', () => {
    const raw = {
      kind: 'spawned',
      chatroomId: 'room',
      role: 'builder',
      pid: 7,
      model: 'gpt-4',
      revisionKey: 'spawned:legacy',
      emittedAt: 6_000,
    };
    expect(normalizeAgentLifecycleFact(raw)).toEqual(raw);
  });

  it.each([
    {
      label: 'null configuration',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({ ...raw, configuration: null }),
    },
    {
      label: 'incomplete configuration',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({
        ...raw,
        configuration: {
          agentHarness: raw.configuration.agentHarness,
          workingDir: raw.configuration.workingDir,
        },
      }),
    },
    {
      label: 'missing requestId',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({
        ...raw,
        configuration: {
          ...raw.configuration,
          binding: {
            snapshotId: raw.configuration.binding.snapshotId,
            workspaceId: raw.configuration.binding.workspaceId,
          },
        },
      }),
    },
    {
      label: 'missing workspaceId',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({
        ...raw,
        configuration: {
          ...raw.configuration,
          binding: {
            snapshotId: raw.configuration.binding.snapshotId,
            requestId: raw.configuration.binding.requestId,
          },
        },
      }),
    },
    {
      label: 'unsupported harness',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({
        ...raw,
        configuration: { ...raw.configuration, agentHarness: 'unknown-harness' },
      }),
    },
    {
      label: 'extra nested field',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({
        ...raw,
        configuration: {
          ...raw.configuration,
          binding: { ...raw.configuration.binding, nestedExtra: 'nope' },
        },
      }),
    },
    {
      label: 'current payload carrying a top-level model',
      mutate: (raw: ReturnType<typeof currentSpawn>) => ({ ...raw, model: 'gpt-4' }),
    },
  ])('rejects a current spawn payload with $label', ({ mutate }) => {
    expect(() => normalizeAgentLifecycleFact(mutate(currentSpawn()))).toThrow();
  });
});
