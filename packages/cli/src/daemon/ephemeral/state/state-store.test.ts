import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { statePath } from '../paths.js';
import { ensureFleetId, readFleetState, updateFleetState, writeFleetState } from './state-store.js';

function record(id: string) {
  return {
    id,
    type: 'docker' as const,
    image: 'chatroom-ephemeral:1.0.0',
    createdAt: new Date().toISOString(),
    recordedState: 'running' as const,
    recordedAt: new Date().toISOString(),
    credentialId: `credential-${id}`,
  };
}

describe('fleet state store', () => {
  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'fleet-state-'));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it('starts from an empty state when the file is missing', async () => {
    const { state, warning } = await readFleetState(home);
    expect(warning).toBeUndefined();
    expect(state.version).toBe('1');
    expect(state.fleetId.length).toBeGreaterThan(0);
    expect(state.containers).toEqual({});
  });

  it('writes and reads a state round trip with owner-only mode', async () => {
    const state = {
      version: '1' as const,
      fleetId: 'fleet-1',
      updatedAt: '',
      containers: { a: record('a') },
    };
    await writeFleetState(state, home);
    expect((await stat(statePath(home))).mode & 0o777).toBe(0o600);
    const read = await readFleetState(home);
    expect(read.state.fleetId).toBe('fleet-1');
    expect(read.state.containers['a']?.credentialId).toBe('credential-a');
  });

  it('warns and returns an empty state for corrupt JSON', async () => {
    await writeFleetState(
      { version: '1', fleetId: 'fleet-1', updatedAt: '', containers: {} },
      home
    );
    await writeFile(statePath(home), '{not json');
    const read = await readFleetState(home);
    expect(read.warning).toMatch(/not valid JSON/);
    expect(read.state.containers).toEqual({});
  });

  it('warns and returns an empty state for an invalid shape', async () => {
    await writeFleetState(
      { version: '1', fleetId: 'fleet-1', updatedAt: '', containers: {} },
      home
    );
    await writeFile(statePath(home), JSON.stringify({ version: '2' }));
    const read = await readFleetState(home);
    expect(read.warning).toMatch(/invalid shape/);
  });

  it('rejects a record with an unsafe credential id', async () => {
    const state = {
      version: '1' as const,
      fleetId: 'fleet-1',
      updatedAt: '',
      containers: {
        a: { ...record('a'), credentialId: '../../outside' },
      },
    };
    await writeFleetState(
      { version: '1', fleetId: 'fleet-1', updatedAt: '', containers: {} },
      home
    );
    await writeFile(statePath(home), JSON.stringify(state));
    const read = await readFleetState(home);
    expect(read.warning).toMatch(/invalid shape/);
  });

  it('keeps one fleet id across calls', async () => {
    const first = await ensureFleetId(home);
    const second = await ensureFleetId(home);
    expect(second).toBe(first);
    expect((await readFleetState(home)).state.fleetId).toBe(first);
  });

  it('serializes concurrent read-modify-write operations', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        updateFleetState((state) => {
          state.containers[`c${index}`] = record(`c${index}`);
          return state;
        }, home)
      )
    );
    const { state } = await readFleetState(home);
    expect(Object.keys(state.containers)).toHaveLength(20);
    const raw = await readFile(statePath(home), 'utf8');
    expect(() => JSON.parse(raw)).not.toThrow();
  });
});
