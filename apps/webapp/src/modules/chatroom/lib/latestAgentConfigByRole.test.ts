import { describe, expect, test } from 'vitest';

import { getLatestAgentConfigByRole } from './latestAgentConfigByRole';
import type { AgentConfig } from '../types/machine';

function config(role: string, updatedAt: number, machineId = 'machine-1'): AgentConfig {
  return {
    machineId,
    hostname: 'test-host',
    role,
    agentType: 'cursor-sdk',
    workingDir: '/Users/alice/chatroom',
    model: 'opencode/big-pickle',
    availableHarnesses: ['cursor-sdk'],
    updatedAt,
  };
}

describe('getLatestAgentConfigByRole', () => {
  test('keys by lowercased role and keeps the most recently updated config', () => {
    const latest = getLatestAgentConfigByRole([
      config('Planner', 100),
      config('planner', 200, 'machine-2'),
      config('builder', 50),
    ]);

    expect([...latest.keys()]).toEqual(['planner', 'builder']);
    expect(latest.get('planner')?.machineId).toBe('machine-2');
    expect(latest.get('planner')?.updatedAt).toBe(200);
    expect(latest.get('builder')?.updatedAt).toBe(50);
  });

  test('returns an empty map for no configs', () => {
    expect(getLatestAgentConfigByRole([]).size).toBe(0);
  });

  test('keeps the first config when two rows share an updatedAt', () => {
    const latest = getLatestAgentConfigByRole([
      config('builder', 100, 'machine-1'),
      config('builder', 100, 'machine-2'),
    ]);

    expect(latest.get('builder')?.machineId).toBe('machine-1');
  });
});
