import { describe, expect, it, vi } from 'vitest';

import { stopAgentTargets } from './stop-agent-targets.js';

const make = (role: string, pid: number) => ({
  chatroomId: 'c',
  role,
  pid,
  agentHarness: 'h',
  machineId: 'm',
  targetKey: `m:${role}:${pid}`,
});
function setup(targets: ReturnType<typeof make>[]) {
  const release = vi.fn();
  const d = {
    machineId: 'm',
    stopTimeoutMs: 10_000,
    barrier: { acquire: vi.fn(async () => release) },
    discovery: { listTargets: vi.fn(async () => targets) },
    harnessStop: { stop: vi.fn(async () => {}) },
    liveness: { isAlive: vi.fn(() => false) },
    lifecycle: { enqueueExitedFact: vi.fn(async () => {}) },
    buildRevisionKey: vi.fn(() => 'r'),
  };
  return { d, release };
}
describe('stopAgentTargets', () => {
  it('stops all targets for chatroom scope', async () => {
    const { d } = setup([make('a', 1), make('b', 2)]);
    const r = await stopAgentTargets(d, {
      chatroomId: 'c',
      scope: { kind: 'chatroom' },
      reason: 'user.stop',
      targets: [make('a', 1), make('b', 2)],
    });
    expect(r.targets).toHaveLength(2);
  });
  it('matches agent roles case-insensitively', async () => {
    const { d } = setup([make('Builder', 1), make('reviewer', 2)]);
    const r = await stopAgentTargets(d, {
      chatroomId: 'c',
      scope: { kind: 'agent', role: 'builder' },
      reason: 'user.stop',
      targets: [make('Builder', 1)],
    });
    expect(r.targets).toHaveLength(1);
  });
  it('releases the barrier on failures', async () => {
    const { d, release } = setup([make('a', 1)]);
    d.lifecycle.enqueueExitedFact.mockRejectedValue(new Error('x'));
    const r = await stopAgentTargets(d, {
      chatroomId: 'c',
      scope: { kind: 'chatroom' },
      reason: 'user.stop',
      targets: [make('a', 1)],
    });
    expect(r.failures).toHaveLength(0);
    expect(r.targets).toHaveLength(1);
    expect(r.targets[0]?.lifecycleWarning).toContain('Failed to persist');
    expect(release).toHaveBeenCalledTimes(1);
  });
  it('returns empty discovery', async () => {
    const { d } = setup([]);
    await expect(
      stopAgentTargets(d, { chatroomId: 'c', scope: { kind: 'chatroom' }, reason: 'user.stop' })
    ).resolves.toEqual({ targets: [], failures: [] });
  });
  it('isolates a target failure while stopping its sibling', async () => {
    const { d, release } = setup([make('a', 1), make('b', 2)]);
    d.harnessStop.stop.mockRejectedValueOnce(new Error('failed'));
    d.liveness.isAlive.mockReturnValue(true);
    d.liveness.isAlive
      .mockReturnValueOnce(true)
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(false);
    const r = await stopAgentTargets(d, {
      chatroomId: 'c',
      scope: { kind: 'chatroom' },
      reason: 'user.stop',
      targets: [make('a', 1), make('b', 2)],
    });
    expect(r.targets).toHaveLength(1);
    expect(r.failures).toHaveLength(1);
    expect(release).toHaveBeenCalledOnce();
  });
});
