import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ensureFleetDir, statePath } from '../paths.js';
import { ensureHostId, readHostState, writeHostState } from './state-store.js';

describe('workspace host state store', () => {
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
    const { state, warning } = await readHostState(home);
    expect(warning).toBeUndefined();
    expect(state.version).toBe('2');
    expect(state.hostId.length).toBeGreaterThan(0);
  });

  it('writes and reads a state round trip with owner-only mode', async () => {
    await writeHostState({ version: '2', hostId: 'host-1', updatedAt: '' }, home);
    expect((await stat(statePath(home))).mode & 0o777).toBe(0o600);
    const read = await readHostState(home);
    expect(read.state.hostId).toBe('host-1');
  });

  it('reads a legacy fleetId as the host id', async () => {
    await writeRaw({
      version: '2',
      fleetId: 'legacy-host',
      updatedAt: '2026-01-01T00:00:00.000Z',
      machines: {},
    });

    const { state, warning } = await readHostState(home);

    expect(warning).toBeUndefined();
    expect(state.hostId).toBe('legacy-host');
  });

  it('warns for a corrupt or unknown shape and returns a fresh state', async () => {
    await writeRaw({ version: '9', hostId: 'x' });
    expect((await readHostState(home)).warning).toMatch(/invalid shape/);

    await ensureFleetDir(home);
    await writeFile(statePath(home), '{not json');
    expect((await readHostState(home)).warning).toMatch(/not valid JSON/);
  });

  it('ensures a stable host id across repeated calls', async () => {
    const first = await ensureHostId(home);
    const second = await ensureHostId(home);
    expect(second).toBe(first);
    const raw = JSON.parse(await readFile(statePath(home), 'utf8')) as { hostId: string };
    expect(raw.hostId).toBe(first);
  });
});
