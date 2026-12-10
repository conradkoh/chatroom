import { hostname } from 'node:os';

import { describe, expect, it } from 'vitest';

import { machineIdForRecord, mirrorState, payloadForRecord } from './sync-payload.js';
import type { MachineRecord, RecordedState } from '../state/state-store.js';

function record(recordedState: RecordedState): MachineRecord {
  return {
    id: '0123456789abcdef0123456789abcdef',
    type: 'docker',
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: '2026-01-02T03:04:05.000Z',
    recordedState,
    recordedAt: '2026-01-02T03:04:06.000Z',
    credentialId: 'credential-1',
  };
}

describe('mirror payload', () => {
  it('maps the host states to the two card states', () => {
    expect(mirrorState('running')).toBe('running');
    expect(mirrorState('stopped')).toBe('stopped');
    expect(mirrorState('orphaned')).toBe('stopped');
  });

  it('uses the first 12 characters of the runtime id', () => {
    expect(machineIdForRecord(record('running'))).toBe('0123456789ab');
  });

  it('maps a record to the mirror payload with an epoch creation time', () => {
    const payload = payloadForRecord(record('running'), { hostname: 'host-a', os: 'darwin' });

    expect(payload).toEqual({
      hostname: 'host-a',
      os: 'darwin',
      fleetState: 'running',
      fleetImage: 'chatroom-ephemeral:1.0.0',
      fleetCreatedAt: Date.parse('2026-01-02T03:04:05.000Z'),
    });
  });

  it('maps orphaned to stopped in the payload', () => {
    const payload = payloadForRecord(record('orphaned'), { hostname: 'host-a', os: 'linux' });
    expect(payload.fleetState).toBe('stopped');
  });

  it('falls back to this host identity', () => {
    const payload = payloadForRecord(record('stopped'));
    expect(payload.hostname).toBe(hostname());
    expect(payload.os).toBe(process.platform);
  });
});
