import { describe, expect, it } from 'vitest';

import { buildWorkspaceLabelMap } from './agent-workspace-labels';
import type { Doc } from '../../../../convex/_generated/dataModel';

function workspace(
  id: string,
  machineId: string,
  workingDir: string,
  hostname = `${machineId}-host`
): Doc<'chatroom_workspaces'> {
  return {
    _id: id,
    _creationTime: 0,
    chatroomId: 'room',
    machineId,
    workingDir,
    hostname,
    registeredAt: 0,
  } as unknown as Doc<'chatroom_workspaces'>;
}

function machine(machineId: string, alias?: string): Doc<'chatroom_machines'> {
  return {
    _id: machineId,
    _creationTime: 0,
    machineId,
    hostname: `${machineId}-host`,
    ...(alias ? { alias } : {}),
  } as unknown as Doc<'chatroom_machines'>;
}

describe('buildWorkspaceLabelMap', () => {
  it('uses the machine label alone when aliases are unique', () => {
    const machines = new Map([
      ['m1', machine('m1', 'laptop')],
      ['m2', machine('m2', 'desktop')],
    ]);
    const labels = buildWorkspaceLabelMap(
      [workspace('w1', 'm1', '/repo/one'), workspace('w2', 'm2', '/repo/two')],
      machines
    );

    expect(labels.get('w1' as never)).toBe('laptop');
    expect(labels.get('w2' as never)).toBe('desktop');
  });

  it('appends the directory only when aliases repeat', () => {
    const machines = new Map([['m1', machine('m1', 'laptop')]]);
    const labels = buildWorkspaceLabelMap(
      [workspace('w1', 'm1', '/repo/one'), workspace('w2', 'm1', '/repo/two')],
      machines
    );

    expect(labels.get('w1' as never)).toBe('laptop (/repo/one)');
    expect(labels.get('w2' as never)).toBe('laptop (/repo/two)');
  });
});
