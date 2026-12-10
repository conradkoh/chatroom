/**
 * Docker-gated integration test.
 *
 * Runs only when a Docker runtime answers and the fleet image exists locally.
 * It exercises the real adapter, the real image and a real container:
 * create, one authenticated ping, delete, and an empty fleet afterwards.
 *
 * Run with: pnpm --filter chatroom-cli test:integration
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getVersion } from '../../version.js';
import { createContainer } from './application/create-container.js';
import { deleteContainer } from './application/delete-container.js';
import { pingContainer } from './application/ping-container.js';
import { fleetImageRef } from './image.js';
import { createDockerodeRuntime } from './runtime/dockerode-runtime.js';

describe('fleet integration', () => {
  it('creates, pings and deletes a real container', async (context) => {
    const runtime = createDockerodeRuntime();
    const available = await runtime
      .listFleetContainers()
      .then(() => true)
      .catch(() => false);
    if (!available) {
      context.skip();
      return;
    }

    const image = fleetImageRef(getVersion());
    if (!(await runtime.imageExists(image).catch(() => false))) {
      context.skip();
      return;
    }

    const home = await mkdtemp(join(tmpdir(), 'fleet-integration-'));
    try {
      const created = await createContainer({ runtime, homeDir: home }, { image, type: 'docker' });
      expect(created.state).toBe('running');

      const ping = await pingContainer({ runtime, homeDir: home }, { containerId: created.id });
      expect(ping.version.length).toBeGreaterThan(0);
      expect(ping.rttMs).toBeGreaterThanOrEqual(0);

      const deleted = await deleteContainer(
        { runtime, homeDir: home },
        { containerId: created.id }
      );
      expect(deleted.removed).toBe('container');

      const fleetIds = (await runtime.listFleetContainers()).filter(
        (container) => container.id === created.id
      );
      expect(fleetIds).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 180_000);
});
