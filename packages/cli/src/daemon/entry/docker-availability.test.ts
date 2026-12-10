import { afterEach, describe, expect, it } from 'vitest';

import { createDockerAvailabilityProbe } from './docker-availability.js';

const originalDockerHost = process.env['DOCKER_HOST'];

afterEach(() => {
  if (originalDockerHost === undefined) {
    delete process.env['DOCKER_HOST'];
  } else {
    process.env['DOCKER_HOST'] = originalDockerHost;
  }
});

describe('createDockerAvailabilityProbe', () => {
  it('reports true when Docker answers', async () => {
    const probe = createDockerAvailabilityProbe({ check: async () => ({ Version: '29.8.2' }) });
    await expect(probe.check()).resolves.toBe(true);
  });

  it('reports false when Docker refuses the call', async () => {
    const probe = createDockerAvailabilityProbe({
      check: async () => {
        throw new Error('connect ENOENT /var/run/docker.sock');
      },
    });
    await expect(probe.check()).resolves.toBe(false);
  });

  it('reports unknown when the endpoint cannot be resolved', async () => {
    process.env['DOCKER_HOST'] = 'ftp://docker.example';
    const probe = createDockerAvailabilityProbe();
    await expect(probe.check()).resolves.toBeUndefined();
  });

  it('bounds a hung probe as unavailable', async () => {
    const probe = createDockerAvailabilityProbe({
      check: () => new Promise(() => undefined),
    });
    await expect(probe.check()).resolves.toBe(false);
  }, 10_000);
});
