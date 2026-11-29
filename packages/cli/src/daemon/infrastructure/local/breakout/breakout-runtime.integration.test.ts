/**
 * Opt-in: proves a room container runs as a non-root user and carries no leaked credential.
 *
 * Requires a local Docker engine and the `chatroom-breakout-claude:dev` image
 * (`pnpm --filter chatroom-cli breakout-image:build`). Override both with CHATROOM_BREAKOUT_IMAGE
 * (e.g. a stock image for mechanics-only runs).
 * Run: CHATROOM_DOCKER_IT=1 pnpm --filter chatroom-cli test:integration
 */

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ensureBreakoutContainer,
  type BreakoutContainerSpec,
} from './breakout-container-runtime.js';
import { buildBreakoutExecEnv } from './breakout-exec-env.js';
import { createDockerCli, DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';

const enabled = process.env.CHATROOM_DOCKER_IT === '1';
const IMAGE = process.env.CHATROOM_BREAKOUT_IMAGE ?? 'chatroom-breakout-claude:dev';
const CHATROOM_ID = `it${Date.now().toString(36)}`;
const CONTAINER = `chatroom-breakout-${CHATROOM_ID}`;
const SECRET = 'sk-ant-oat-INTEGRATION-SECRET';

describe.skipIf(!enabled)('breakout container (Docker)', () => {
  let docker: DockerCli;
  let workspace: string;
  let spec: BreakoutContainerSpec;

  beforeAll(async () => {
    docker = createDockerCli();
    workspace = await fs.mkdtemp(join(tmpdir(), 'breakout-it-'));
    spec = {
      chatroomId: CHATROOM_ID,
      containerName: CONTAINER,
      imageRef: IMAGE,
      hostWorkspaceDir: workspace,
      homeVolume: `chatroom-breakout-${CHATROOM_ID}-home`,
      machineId: 'it-machine',
      convexUrl: 'https://chatroom-cloud.duskfare.com',
      hostUid: process.getuid?.() ?? 1000,
      hostGid: process.getgid?.() ?? 1000,
    };
  });

  afterAll(async () => {
    // Test cleanup only: the daemon itself never removes a container or volume.
    await docker.run(['rm', '-f', CONTAINER], { timeoutMs: DOCKER_TIMEOUT_MS.oneShot });
    await docker.run(['volume', 'rm', '-f', spec.homeVolume], {
      timeoutMs: DOCKER_TIMEOUT_MS.volume,
    });
    await fs.rm(workspace, { recursive: true, force: true });
  });

  it('creates and starts a container that runs as a non-root uid', async () => {
    const result = await ensureBreakoutContainer(docker, spec, () => undefined);
    expect(result).toEqual({ ok: true });

    const uid = await docker.run(['exec', CONTAINER, 'sh', '-c', 'id -u'], {
      timeoutMs: DOCKER_TIMEOUT_MS.oneShot,
    });
    expect(uid.exitCode).toBe(0);
    expect(Number(uid.stdout.trim())).not.toBe(0);
  });

  it('exposes exactly one credential and no ANTHROPIC_API_KEY to the exec process', async () => {
    const env = buildBreakoutExecEnv({
      sdkEnv: { ANTHROPIC_API_KEY: 'leak', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9000' },
      credential: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 },
      breakoutSessionId: 'session-it',
      chatroomId: CHATROOM_ID,
      containerConvexUrl: null,
    });

    // Same contract as the launcher: `-e NAME` in argv, values only in the docker client env.
    const probe = await docker.run(
      [
        'exec',
        ...env.names.flatMap((name) => ['-e', name]),
        CONTAINER,
        'sh',
        '-c',
        'printf "%s\\n" "${ANTHROPIC_API_KEY-unset}" "${CLAUDE_CODE_OAUTH_TOKEN-unset}" "${CHATROOM_BREAKOUT_SESSION-unset}"',
      ],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot, env: { ...process.env, ...env.values } }
    );

    expect(probe.exitCode).toBe(0);
    const [apiKey, oauth, session] = probe.stdout.trim().split('\n');
    expect(apiKey).toBe('unset');
    expect(oauth).toBe(SECRET);
    expect(session).toBe('session-it');
  });

  it('keeps the secret out of the container configuration', async () => {
    const inspect = await docker.run(['container', 'inspect', CONTAINER], {
      timeoutMs: DOCKER_TIMEOUT_MS.inspect,
    });
    expect(inspect.exitCode).toBe(0);
    expect(inspect.stdout).not.toContain(SECRET);
    expect(inspect.stdout).not.toMatch(/ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN/);
  });

  it('stops without removing the container', async () => {
    const stop = await docker.run(['stop', '-t', '5', CONTAINER], {
      timeoutMs: DOCKER_TIMEOUT_MS.stop,
    });
    expect(stop.exitCode).toBe(0);

    const inspect = await docker.run(['container', 'inspect', CONTAINER], {
      timeoutMs: DOCKER_TIMEOUT_MS.inspect,
    });
    expect(inspect.exitCode).toBe(0);
  });
});
