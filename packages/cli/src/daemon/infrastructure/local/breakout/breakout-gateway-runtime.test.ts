import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createBreakoutGatewayRuntime,
  resolveBreakoutGatewayBindHost,
} from './breakout-gateway-runtime.js';
import type { BreakoutGatewayServerDeps } from './breakout-gateway-server.js';
import { createFakeDockerCli } from './testing/fake-docker-cli.js';

const started = vi.hoisted(() => ({ count: 0, urls: [] as string[] }));

/** The real listener is covered by its own suite; here the start count and URL are the seam. */
vi.mock('./breakout-gateway-server.js', () => ({
  startBreakoutGatewayServer: vi.fn(async (deps: BreakoutGatewayServerDeps) => {
    started.count += 1;
    started.urls.push(deps.bindHost);
    return {
      port: 41000,
      stop: vi.fn(async () => undefined),
    };
  }),
}));

function gatewayDeps() {
  return {
    handoff: async () => ({ success: true }),
    verifySession: async () => true,
  };
}

beforeEach(() => {
  started.count = 0;
  started.urls = [];
});

describe('resolveBreakoutGatewayBindHost', () => {
  it('binds loopback on darwin without calling docker', async () => {
    const docker = createFakeDockerCli();

    await expect(resolveBreakoutGatewayBindHost({ platform: 'darwin', docker })).resolves.toBe(
      '127.0.0.1'
    );
    expect(docker.calls).toHaveLength(0);
  });

  it('binds loopback on win32 without calling docker', async () => {
    const docker = createFakeDockerCli();

    await expect(resolveBreakoutGatewayBindHost({ platform: 'win32', docker })).resolves.toBe(
      '127.0.0.1'
    );
    expect(docker.calls).toHaveLength(0);
  });

  it('parses the Docker bridge gateway on linux', async () => {
    const docker = createFakeDockerCli({
      respond: (args) =>
        args[0] === 'network' && args[1] === 'inspect' ? { stdout: '172.17.0.1\n' } : undefined,
    });

    await expect(resolveBreakoutGatewayBindHost({ platform: 'linux', docker })).resolves.toBe(
      '172.17.0.1'
    );
    expect(docker.calls[0]!.args).toEqual([
      'network',
      'inspect',
      'bridge',
      '--format',
      '{{(index .IPAM.Config 0).Gateway}}',
    ]);
  });

  it('refuses a timed-out bridge inspect on linux', async () => {
    const docker = createFakeDockerCli({
      respond: () => ({ exitCode: null, timedOut: true, stdout: '172.17.0.1' }),
    });

    await expect(
      resolveBreakoutGatewayBindHost({ platform: 'linux', docker })
    ).rejects.toMatchObject({ code: 'BREAKOUT_GATEWAY_UNAVAILABLE' });
  });

  it('refuses an unparsable bridge gateway on linux', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ stdout: 'garbage' }) });

    await expect(
      resolveBreakoutGatewayBindHost({ platform: 'linux', docker })
    ).rejects.toMatchObject({ code: 'BREAKOUT_GATEWAY_UNAVAILABLE' });
  });

  it('refuses a wildcard bridge gateway on linux', async () => {
    const docker = createFakeDockerCli({ respond: () => ({ stdout: '0.0.0.0' }) });

    await expect(
      resolveBreakoutGatewayBindHost({ platform: 'linux', docker })
    ).rejects.toMatchObject({ code: 'BREAKOUT_GATEWAY_UNAVAILABLE' });
  });
});

describe('createBreakoutGatewayRuntime', () => {
  it('starts one listener for concurrent callers and returns one container URL', async () => {
    const runtime = createBreakoutGatewayRuntime({
      docker: createFakeDockerCli(),
      platform: 'darwin',
      ...gatewayDeps(),
    });

    const [first, second] = await Promise.all([runtime.ensureStarted(), runtime.ensureStarted()]);

    expect(started.count).toBe(1);
    expect(first.containerUrl).toBe('http://host.docker.internal:41000');
    expect(second.containerUrl).toBe(first.containerUrl);
    await runtime.stop();
  });

  it('reuses the listener for later callers', async () => {
    const runtime = createBreakoutGatewayRuntime({
      docker: createFakeDockerCli(),
      platform: 'darwin',
      ...gatewayDeps(),
    });

    await runtime.ensureStarted();
    await runtime.ensureStarted();

    expect(started.count).toBe(1);
    await runtime.stop();
  });

  it('retries after a failed start', async () => {
    let attempts = 0;
    const docker = createFakeDockerCli({
      respond: (args) => {
        if (args[0] !== 'network') return undefined;
        attempts += 1;
        return attempts === 1 ? { exitCode: 1, stderr: 'no bridge' } : { stdout: '172.17.0.1' };
      },
    });
    const runtime = createBreakoutGatewayRuntime({ docker, platform: 'linux', ...gatewayDeps() });

    await expect(runtime.ensureStarted()).rejects.toMatchObject({
      code: 'BREAKOUT_GATEWAY_UNAVAILABLE',
    });
    await expect(runtime.ensureStarted()).resolves.toEqual({
      containerUrl: 'http://host.docker.internal:41000',
    });
    await runtime.stop();
  });

  it('stops the listener and can start a new one', async () => {
    const runtime = createBreakoutGatewayRuntime({
      docker: createFakeDockerCli(),
      platform: 'darwin',
      ...gatewayDeps(),
    });

    await runtime.ensureStarted();
    await runtime.stop();
    await runtime.ensureStarted();

    expect(started.count).toBe(2);
    await runtime.stop();
  });
});
