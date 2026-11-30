import { describe, expect, it } from 'vitest';

import { withRoomHarnesses } from './harnessSource';
import type { AgentHarness, MachineInfo } from '../../types/machine';

const ROOM_HARNESSES: AgentHarness[] = ['claude-sdk', 'opencode-sdk', 'pi-sdk'];

function machine(machineId: string, availableHarnesses: AgentHarness[]): MachineInfo {
  return { machineId, hostname: machineId, os: 'linux', availableHarnesses, harnessVersions: {} };
}

describe('withRoomHarnesses', () => {
  it('offers the room image harnesses in a breakout room, even when the host lacks them', () => {
    expect(withRoomHarnesses([machine('m1', ['claude-sdk'])], ROOM_HARNESSES)).toEqual([
      machine('m1', ['claude-sdk', 'opencode-sdk', 'pi-sdk']),
    ]);
  });

  it('hides a host harness the room image cannot run', () => {
    expect(
      withRoomHarnesses([machine('m1', ['cursor-sdk', 'claude-sdk'])], ['claude-sdk'])
    ).toEqual([machine('m1', ['claude-sdk'])]);
  });

  it('keeps the host report for a main room', () => {
    const machines = [machine('m1', ['claude-sdk'])];
    expect(withRoomHarnesses(machines, null)).toBe(machines);
  });

  it('offers nothing while the room context loads', () => {
    expect(withRoomHarnesses([machine('m1', ['claude-sdk'])], undefined)).toEqual([
      machine('m1', []),
    ]);
  });

  it('applies the room contract to every machine in the room', () => {
    expect(
      withRoomHarnesses(
        [machine('m1', ['claude-sdk']), machine('m2', ['cursor-sdk'])],
        ROOM_HARNESSES
      )
    ).toEqual([machine('m1', ROOM_HARNESSES), machine('m2', ROOM_HARNESSES)]);
  });
});
