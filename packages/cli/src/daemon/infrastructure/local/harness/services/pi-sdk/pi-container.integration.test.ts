/**
 * Opt-in: proves a room container runs `pi --mode rpc --no-session` for the pi-sdk harness and that
 * the daemon speaks Pi's strict-JSONL RPC to it over `docker exec -i`.
 *
 * Requires a local Docker engine and the `chatroom-breakout:dev` image
 * (`pnpm --filter chatroom-cli breakout-image:build`). Override the image with CHATROOM_BREAKOUT_IMAGE
 * and the model with CHATROOM_PI_IT_MODEL.
 * Run: CHATROOM_DOCKER_IT=1 pnpm --filter chatroom-cli test:integration
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { spawnRoomPi } from './pi-room-rpc.js';
import { PiRpcClient } from './pi-rpc-client.js';
import { assertContainerHarnessReady } from '../../../breakout/breakout-container-preflight.js';
import {
  ensureBreakoutContainer,
  type BreakoutContainerSpec,
} from '../../../breakout/breakout-container-runtime.js';
import type { BreakoutExecTarget } from '../../../breakout/breakout-exec-target.js';
import {
  createDockerCli,
  DOCKER_TIMEOUT_MS,
  type DockerCli,
} from '../../../breakout/docker-cli.js';

const enabled = process.env.CHATROOM_DOCKER_IT === '1';
const IMAGE = process.env.CHATROOM_BREAKOUT_IMAGE ?? 'chatroom-breakout:dev';
const MODEL = process.env.CHATROOM_PI_IT_MODEL ?? 'opencode-go/deepseek-v4.1-flash';
const PI_BINARY = 'pi';
const CHATROOM_ID = `itpi${Date.now().toString(36)}`;
const CONTAINER = `chatroom-breakout-${CHATROOM_ID}`;
const HOME_VOLUME = `chatroom-breakout-${CHATROOM_ID}-home`;
const DUMMY_KEY = 'sk-opencode-INTEGRATION-DUMMY';
const EXIT_GRACE_MS = 20_000;

/** Resolves true once the child has exited, or false when `ms` pass first. */
function waitForExit(child: ChildProcessWithoutNullStreams, ms: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve(true);
    });
  });
}

describe.skipIf(!enabled)('pi --mode rpc inside the room container (Docker)', () => {
  let docker: DockerCli;
  let workspace: string;
  let target: BreakoutExecTarget;

  beforeAll(async () => {
    docker = createDockerCli();
    workspace = await fs.mkdtemp(join(tmpdir(), 'pi-container-it-'));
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
      opencodeHostPort: async () => 0,
    };
  });

  afterAll(async () => {
    // Test cleanup only: the daemon itself never removes a container or volume.
    await docker.run(['rm', '-f', CONTAINER], { timeoutMs: DOCKER_TIMEOUT_MS.oneShot });
    await docker.run(['volume', 'rm', '-f', HOME_VOLUME], { timeoutMs: DOCKER_TIMEOUT_MS.volume });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('answers a correlated get_state, streams a prompt run, and shuts down clean', async () => {
    await expect(
      assertContainerHarnessReady(docker, CONTAINER, { harness: 'pi-sdk', binary: PI_BINARY })
    ).resolves.toBeUndefined();

    const child = spawnRoomPi({
      docker,
      target,
      workingDir: workspace,
      resolvedConvexUrl: 'https://chatroom-cloud.duskfare.com',
      model: MODEL,
      thinking: 'low',
      systemPrompt: 'You are a protocol smoke test.',
    });
    const client = new PiRpcClient(child);

    // A correlated response proves LF framing and id correlation against the real container.
    const state = await client.getState();
    expect(state.sessionId.length).toBeGreaterThan(0);

    const events: string[] = [];
    client.onEvent((event) => events.push(event.type));
    const accepted = await client.request({
      type: 'prompt',
      message: 'Reply with the single word: pong.',
    });
    expect(accepted.command).toBe('prompt');
    // A dummy key makes the provider call fail; the event stream still proves the run started.
    await vi.waitFor(() => expect(events).toContain('agent_start'), {
      timeout: 60_000,
      interval: 500,
    });

    // Shutdown mirrors the daemon's stop(): close stdin so Pi exits in order, then signal the exec
    // child. The launcher's kill() is what removes the exec's pid file; a natural exit leaves it.
    client.close();
    await waitForExit(child, EXIT_GRACE_MS);
    child.kill('SIGTERM');
    expect(await waitForExit(child, EXIT_GRACE_MS)).toBe(true);

    const piProcesses = await docker.run(
      ['exec', CONTAINER, 'sh', '-c', "pgrep -f '[p]i --mode rpc' | wc -l"],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
    );
    expect(piProcesses.stdout.trim()).toBe('0');
    const pidFiles = await docker.run(
      ['exec', CONTAINER, 'sh', '-c', 'ls /tmp/chatroom-exec/*.pid 2>/dev/null | wc -l'],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
    );
    expect(pidFiles.stdout.trim()).toBe('0');
  });
});
