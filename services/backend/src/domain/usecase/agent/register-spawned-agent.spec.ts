import { describe, expect, test } from 'vitest';

import { api } from '../../../../convex/_generated/api';
import { t } from '../../../../test.setup';

async function setup(id: string) {
  await t.mutation(api.auth.loginAnon, { sessionId: id as any });
  const chatroomId = await t.mutation(api.chatrooms.create, {
    sessionId: id as any,
    teamId: 'duo',
    teamName: 'Duo',
    teamRoles: ['planner', 'builder'],
    teamEntryPoint: 'planner',
  });
  const machineId = `register-${id}`;
  await t.mutation(api.machines.register, {
    sessionId: id as any,
    machineId,
    hostname: 'test',
    os: 'linux',
    availableHarnesses: ['opencode-sdk'],
  });
  await t.mutation(api.machines.sendCommand, {
    sessionId: id as any,
    machineId,
    type: 'start-agent',
    payload: {
      chatroomId,
      role: 'builder',
      model: 'test-model',
      agentHarness: 'opencode-sdk',
      workingDir: '/workspace',
    },
  });
  return { sessionId: id, chatroomId, machineId };
}

describe('registerSpawnedAgentIfAuthorized', () => {
  test('accepts a current fact with its authorized binding and records PID', async () => {
    const { sessionId, chatroomId, machineId } = await setup('register-accept');
    const intent = {
      agentHarness: 'opencode-sdk' as const,
      model: 'test-model',
      workingDir: '/workspace',
    };
    const authorization = await t.mutation(api.machines.authorizeAgentStart, {
      sessionId: sessionId as never,
      machineId,
      chatroomId,
      role: 'builder',
      configuration: intent,
    });
    expect(authorization).toMatchObject({
      allowed: true,
      binding: { workspaceId: null },
    });
    if (!('binding' in authorization)) throw new Error('missing binding');
    const binding = authorization.binding;

    const result = await t.mutation(api.machines.projectAgentLifecycleFact, {
      sessionId: sessionId as never,
      machineId,
      fact: {
        kind: 'spawned',
        chatroomId,
        role: 'builder',
        pid: 12345,
        configuration: { ...intent, binding },
        revisionKey: 'spawn-register-accept',
        emittedAt: 1000,
      },
    });
    expect(result).toEqual({ success: true });

    const status = await t.run((ctx) =>
      ctx.db
        .query('chatroom_agentRoleStatusReadModel')
        .withIndex('by_chatroom_workspace_role', (q) =>
          q.eq('chatroomId', chatroomId).eq('workspaceId', undefined).eq('role', 'builder')
        )
        .first()
    );
    expect(status?.observedPid).toBe(12345);
    expect(status?.workspaceId).toBeUndefined();
  });
});
