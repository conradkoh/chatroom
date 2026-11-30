/**
 * Opt-in: proves a room container runs `opencode serve` for the opencode-sdk harness and that the
 * daemon reaches it through the published loopback port with Basic auth.
 *
 * Requires a local Docker engine and the `chatroom-breakout:dev` image
 * (`pnpm --filter chatroom-cli breakout-image:build`). Override with CHATROOM_BREAKOUT_IMAGE.
 * Run: CHATROOM_DOCKER_IT=1 pnpm --filter chatroom-cli test:integration
 */

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OpenCode } from '@opencode/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OPENCODE_COMMAND } from './binary-agent-service.js';
import { ensureLocation } from './ensure-location.js';
import { serverAuthHeaders, toHostBaseUrl, waitForListeningUrl } from './parse-listening-url.js';
import { assertContainerHarnessReady } from '../../../breakout/breakout-container-preflight.js';
import {
  BREAKOUT_OPENCODE_CONTAINER_BIND_HOST,
  BREAKOUT_OPENCODE_CONTAINER_PORT,
  ensureBreakoutContainer,
  resolvePublishedPort,
  type BreakoutContainerSpec,
} from '../../../breakout/breakout-container-runtime.js';
import type { BreakoutExecTarget } from '../../../breakout/breakout-exec-target.js';
import {
  createDockerCli,
  DOCKER_TIMEOUT_MS,
  type DockerCli,
} from '../../../breakout/docker-cli.js';
import { createDockerExecSpawner } from '../../../breakout/docker-exec-launcher.js';

const enabled = process.env.CHATROOM_DOCKER_IT === '1';
const IMAGE = process.env.CHATROOM_BREAKOUT_IMAGE ?? 'chatroom-breakout:dev';
const CHATROOM_ID = `itopen${Date.now().toString(36)}`;
const CONTAINER = `chatroom-breakout-${CHATROOM_ID}`;
const HOME_VOLUME = `chatroom-breakout-${CHATROOM_ID}-home`;
const DUMMY_KEY = 'sk-opencode-INTEGRATION-DUMMY';

describe.skipIf(!enabled)('opencode serve inside the room container (Docker)', () => {
  let docker: DockerCli;
  let workspace: string;
  let target: BreakoutExecTarget;

  beforeAll(async () => {
    docker = createDockerCli();
    workspace = await fs.mkdtemp(join(tmpdir(), 'opencode-container-it-'));
    const spec: BreakoutContainerSpec = {
      chatroomId: CHATROOM_ID,
      containerName: CONTAINER,
      imageRef: IMAGE,
      hostWorkspaceDir: workspace,
      homeVolume: HOME_VOLUME,
      machineId: 'it-machine',
      convexUrl: 'https://chatroom-cloud.duskfare.com',
      hostUid: process.getuid?.() ?? 1000,
      hostGid: process.getgid?.() ?? 1000,
    };
    await expect(ensureBreakoutContainer(docker, spec, () => undefined)).resolves.toEqual({
      ok: true,
    });
    target = {
      chatroomId: CHATROOM_ID,
      containerName: CONTAINER,
      hostWorkspaceDir: workspace,
      ensureRunning: async () => undefined,
      credentials: { opencode: { kind: 'api_key', secret: DUMMY_KEY, updatedAt: 1 } },
      breakoutSessionId: 'session-it',
      containerConvexUrl: null,
      gatewayUrl: 'http://host.docker.internal:41000',
      opencodeHostPort: async () => {
        const port = await resolvePublishedPort(
          docker,
          CONTAINER,
          BREAKOUT_OPENCODE_CONTAINER_PORT
        );
        if (port === null) throw new Error(`${CONTAINER} publishes no OpenCode port`);
        return port;
      },
    };
  });

  afterAll(async () => {
    // Test cleanup only: the daemon itself never removes a container or volume.
    await docker.run(['rm', '-f', CONTAINER], { timeoutMs: DOCKER_TIMEOUT_MS.oneShot });
    await docker.run(['volume', 'rm', '-f', HOME_VOLUME], { timeoutMs: DOCKER_TIMEOUT_MS.volume });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  /** `opencode serve` processes in the container; the bracket keeps pgrep from matching itself. */
  async function serveProcessCount(): Promise<number> {
    const probe = await docker.run(
      ['exec', CONTAINER, 'sh', '-c', "pgrep -f '[o]pencode serve' | wc -l"],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
    );
    expect(probe.exitCode).toBe(0);
    return Number(probe.stdout.trim());
  }

  it('serves over the published port with Basic auth, answers a request, and dies on kill', async () => {
    await expect(
      assertContainerHarnessReady(docker, CONTAINER, {
        harness: 'opencode-sdk',
        binary: OPENCODE_COMMAND,
      })
    ).resolves.toBeUndefined();

    const child = createDockerExecSpawner(docker, target, {
      harness: 'opencode-sdk',
      argv: [
        OPENCODE_COMMAND,
        'serve',
        '--print-logs',
        '--log-level',
        'warn',
        '--hostname',
        BREAKOUT_OPENCODE_CONTAINER_BIND_HOST,
        '--port',
        String(BREAKOUT_OPENCODE_CONTAINER_PORT),
      ],
    });

    const { url, password } = await waitForListeningUrl(child, { timeoutMs: 60_000 });
    expect(url).toBe(
      `http://${BREAKOUT_OPENCODE_CONTAINER_BIND_HOST}:${BREAKOUT_OPENCODE_CONTAINER_PORT}`
    );
    expect(password).toBeTruthy();
    expect(await serveProcessCount()).toBe(1);

    const baseUrl = toHostBaseUrl(url, await target.opencodeHostPort());
    expect(baseUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const headers = serverAuthHeaders(password);
    const client = OpenCode.make({ baseUrl, ...(headers ? { headers } : {}) });
    await ensureLocation(client, '/workspace');
    const agents = await client.agent.list({ location: { directory: '/workspace' } });
    expect(Array.isArray(agents.data)).toBe(true);

    child.kill('SIGTERM');
    const deadline = Date.now() + 10_000;
    let remaining = await serveProcessCount();
    while (remaining > 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      remaining = await serveProcessCount();
    }
    expect(remaining).toBe(0);

    const pidFiles = await docker.run(
      ['exec', CONTAINER, 'sh', '-c', 'ls /tmp/chatroom-exec/*.pid 2>/dev/null | wc -l'],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
    );
    expect(pidFiles.stdout.trim()).toBe('0');
  });
});
