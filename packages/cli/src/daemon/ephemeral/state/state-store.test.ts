import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { statePath, ensureFleetDir } from '../paths.js';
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

  async function writeRaw(content: unknown): Promise<void> {
    await ensureFleetDir(home);
    await writeFile(statePath(home), JSON.stringify(content));
  }

  it('starts from an empty state when the file is missing', async () => {
    const { state, warning } = await readFleetState(home);
    expect(warning).toBeUndefined();
    expect(state.version).toBe('2');
    expect(state.fleetId.length).toBeGreaterThan(0);
    expect(state.machines).toEqual({});
  });

  it('writes and reads a state round trip with owner-only mode', async () => {
    const state = {
      version: '2' as const,
      fleetId: 'fleet-1',
      updatedAt: '',
      machines: { a: { ...record('a'), githubTokenId: 'gh-token-a' } },
    };
    await writeFleetState(state, home);
    expect((await stat(statePath(home))).mode & 0o777).toBe(0o600);
    const read = await readFleetState(home);
    expect(read.state.fleetId).toBe('fleet-1');
    expect(read.state.machines['a']?.credentialId).toBe('credential-a');
    expect(read.state.machines['a']?.githubTokenId).toBe('gh-token-a');
  });

  it('writes version 2 with the machines field', async () => {
    await writeFleetState(
      { version: '2', fleetId: 'fleet-1', updatedAt: '', machines: { a: record('a') } },
      home
    );
    const raw = JSON.parse(await readFile(statePath(home), 'utf8')) as {
      version: string;
      machines: Record<string, unknown>;
      containers?: unknown;
    };
    expect(raw.version).toBe('2');
    expect(Object.keys(raw.machines)).toEqual(['a']);
    expect(raw.containers).toBeUndefined();
  });

  it('reads a version 1 file by mapping containers into machines', async () => {
    await writeFleetState({ version: '2', fleetId: 'fleet-1', updatedAt: '', machines: {} }, home);
    await writeRaw({
      version: '1',
      fleetId: 'fleet-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      containers: { a: record('a') },
    });

    const { state, warning } = await readFleetState(home);

    expect(warning).toBeUndefined();
    expect(state.version).toBe('2');
    expect(state.fleetId).toBe('fleet-1');
    expect(state.machines['a']?.credentialId).toBe('credential-a');
  });

  it('warns for an unknown state version and returns an empty state', async () => {
    await writeRaw({
      version: '3',
      fleetId: 'fleet-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      machines: { a: record('a') },
    });

    const read = await readFleetState(home);

    expect(read.warning).toMatch(/invalid shape/);
    expect(read.state.machines).toEqual({});
  });

  it('rejects a version 1 record with an unsafe credential id', async () => {
    await writeRaw({
      version: '1',
      fleetId: 'fleet-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      containers: { a: { ...record('a'), credentialId: '../../outside' } },
    });

    const read = await readFleetState(home);

    expect(read.warning).toMatch(/invalid shape/);
    expect(read.state.machines).toEqual({});
  });

  it('rewrites a version 1 file as version 2 with machines on the next write', async () => {
    await writeRaw({
      version: '1',
      fleetId: 'fleet-1',
      updatedAt: '2026-01-01T00:00:00.000Z',
      containers: { a: record('a') },
    });

    await updateFleetState((state) => state, home);

    const raw = JSON.parse(await readFile(statePath(home), 'utf8')) as {
      version: string;
      machines: Record<string, unknown>;
      containers?: unknown;
    };
    expect(raw.version).toBe('2');
    expect(Object.keys(raw.machines)).toEqual(['a']);
    expect(raw.containers).toBeUndefined();
  });

  it('warns and returns an empty state for corrupt JSON', async () => {
    await writeFleetState({ version: '2', fleetId: 'fleet-1', updatedAt: '', machines: {} }, home);
    await writeFile(statePath(home), '{not json');
    const read = await readFleetState(home);
    expect(read.warning).toMatch(/not valid JSON/);
    expect(read.state.machines).toEqual({});
  });

  it('warns and returns an empty state for an invalid shape', async () => {
    await writeFleetState({ version: '2', fleetId: 'fleet-1', updatedAt: '', machines: {} }, home);
    await writeFile(statePath(home), JSON.stringify({ version: '2' }));
    const read = await readFleetState(home);
    expect(read.warning).toMatch(/invalid shape/);
  });

  it('rejects a record with an unsafe credential id', async () => {
    const state = {
      version: '2' as const,
      fleetId: 'fleet-1',
      updatedAt: '',
      machines: {
        a: { ...record('a'), credentialId: '../../outside' },
      },
    };
    await writeFleetState({ version: '2', fleetId: 'fleet-1', updatedAt: '', machines: {} }, home);
    await writeFile(statePath(home), JSON.stringify(state));
    const read = await readFleetState(home);
    expect(read.warning).toMatch(/invalid shape/);
  });

  it('round-trips the ephemeral chatroom id and rejects an unsafe one', async () => {
    await updateFleetState((state) => {
      state.machines['a'] = { ...record('a'), ephemeralChatroomId: 'chatroom-1' };
      return state;
    }, home);
    expect((await readFleetState(home)).state.machines['a']?.ephemeralChatroomId).toBe(
      'chatroom-1'
    );

    const raw = JSON.parse(await readFile(statePath(home), 'utf8')) as {
      machines: { a: Record<string, unknown> };
    };
    raw.machines.a['ephemeralChatroomId'] = '../escape';
    await writeFile(statePath(home), JSON.stringify(raw));
    const read = await readFleetState(home);
    // An unsafe key is dropped; the machine record itself stays usable.
    expect(read.state.machines['a']?.id).toBe('a');
    expect(read.state.machines['a']?.ephemeralChatroomId).toBeUndefined();
  });

  it('keeps one fleet id across calls', async () => {
    const first = await ensureFleetId(home);
    const second = await ensureFleetId(home);
    expect(second).toBe(first);
    expect((await readFleetState(home)).state.fleetId).toBe(first);
  });

  it('keeps state per Convex URL', async () => {
    const cloud = 'https://chatroom-cloud.duskfare.com';
    const local = 'http://127.0.0.1:3210';
    await writeFleetState(
      { version: '2', fleetId: 'cloud-fleet', updatedAt: '', machines: { a: record('a') } },
      home,
      cloud
    );

    const other = await readFleetState(home, local);
    expect(other.state.machines).toEqual({});
    expect(other.state.fleetId).not.toBe('cloud-fleet');
    expect((await readFleetState(home, cloud)).state.machines['a']?.id).toBe('a');
  });

  it('serializes concurrent read-modify-write operations', async () => {
    await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        updateFleetState((state) => {
          state.machines[`c${index}`] = record(`c${index}`);
          return state;
        }, home)
      )
    );
    const { state } = await readFleetState(home);
    expect(Object.keys(state.machines)).toHaveLength(20);
    const raw = await readFile(statePath(home), 'utf8');
    expect(() => JSON.parse(raw)).not.toThrow();
  });
});
