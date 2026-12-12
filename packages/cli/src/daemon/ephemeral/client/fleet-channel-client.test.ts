import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { processStartMarker } from '../liveness.js';
import { ensureFleetDir, pidPath } from '../paths.js';
import { connectFleet, waitForFleetReady } from './fleet-channel-client.js';
import { FakeContainerRuntime } from '../runtime/fake-container-runtime.js';
import { startChannelServer } from '../server/channel-server.js';
import type { ChannelServer } from '../server/channel-server.js';

async function writeLiveIdentity(home: string): Promise<void> {
  const marker = processStartMarker(process.pid);
  if (marker === null) throw new Error('The test host cannot read a process start time');
  await ensureFleetDir(home);
  await writeFile(pidPath(home), `${process.pid}\n${marker}\n`);
}

describe('fleet channel client', () => {
  let home: string;
  let server: ChannelServer | null = null;

  beforeEach(async () => {
    // The macOS unix socket limit is 104 bytes. Keep the temporary home short
    // so the scoped `.chatroom/fleets/<hash>/fleet.sock` path fits.
    home = await mkdtemp(join(tmpdir(), 'fleet-sock-'));
  });

  afterEach(async () => {
    await server?.close();
    server = null;
    await rm(home, { recursive: true, force: true });
  });

  it('fails with daemon-not-running when no daemon is alive', async () => {
    const failure = await connectFleet({ requireRunning: true, homeDir: home }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('daemon-not-running');
  });

  it('connects to a live daemon and answers status and list', async () => {
    await writeLiveIdentity(home);
    server = await startChannelServer({ runtime: new FakeContainerRuntime(), homeDir: home });

    const client = await connectFleet({ requireRunning: true, homeDir: home });
    const status = await client.status();
    expect(status.running).toBe(true);
    expect(status.channel).toContain('fleet.sock');
    expect(await client.list()).toEqual([]);
  });

  it('fails with daemon-not-running when the socket is missing', async () => {
    const failure = await connectFleet({ requireRunning: false, homeDir: home }).catch(
      (error: unknown) => error
    );
    expect((failure as { cause: string }).cause).toBe('daemon-not-running');
  });

  it('reports not ready when no daemon answers', async () => {
    expect(await waitForFleetReady(50, 10, home)).toBe(false);
  });

  it('reports ready after one status round trip', async () => {
    await writeLiveIdentity(home);
    server = await startChannelServer({ runtime: new FakeContainerRuntime(), homeDir: home });

    expect(await waitForFleetReady(1000, 20, home)).toBe(true);
  });
});
