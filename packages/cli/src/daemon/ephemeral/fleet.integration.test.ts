/**
 * Docker-gated integration test.
 *
 * Runs only when a Docker runtime answers and the fleet image exists locally.
 * It exercises the real adapter, the real image and a real ephemeral machine:
 * create, one authenticated ping, delete, and an empty fleet afterwards.
 *
 * Run with: pnpm --filter chatroom-cli test:integration
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { getVersion } from '../../version.js';
import { createMachine } from './application/create-machine.js';
import { deleteMachine } from './application/delete-machine.js';
import { pingMachine } from './application/ping-machine.js';
import { createConvexRegistrationProbe } from './application/wait-for-registration.js';
import { createConvexMachineCredentialClient } from './auth/machine-credential-client.js';
import { fleetImageRef } from './image.js';
import { createDockerodeRuntime } from './runtime/dockerode-runtime.js';
import { getSessionId } from '../../infrastructure/auth/storage.js';
import { getConvexClient, getConvexUrl } from '../../infrastructure/convex/client.js';

describe('fleet integration', () => {
  it('creates, pings and deletes a real ephemeral machine', async (context) => {
    const runtime = createDockerodeRuntime();
    const available = await runtime
      .listFleetMachines()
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
      const created = await createMachine(
        {
          runtime,
          homeDir: home,
          convexUrl: getConvexUrl(),
          credentialClient: createConvexMachineCredentialClient({
            getSessionId,
            getClient: getConvexClient,
            getConvexUrl,
          }),
          registrationProbe: createConvexRegistrationProbe({
            getSessionId,
            getClient: getConvexClient,
          }),
          // Never read the developer's GitHub token from an integration test.
          githubTokenReader: async () => ({
            token: null,
            reason: 'the integration test supplies no GitHub token',
            code: 'gh-missing',
          }),
        },
        { image, type: 'docker' }
      );
      expect(created.state).toBe('running');

      const ping = await pingMachine({ runtime, homeDir: home }, { machineId: created.machineId });
      expect(ping.version.length).toBeGreaterThan(0);
      expect(ping.rttMs).toBeGreaterThanOrEqual(0);

      const deleted = await deleteMachine(
        { runtime, homeDir: home },
        { machineId: created.machineId }
      );
      expect(deleted.removed).toBe('docker-container');

      const fleetIds = (await runtime.listFleetMachines()).filter(
        (machine) => machine.id === created.runtimeId
      );
      expect(fleetIds).toEqual([]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }, 180_000);
});
