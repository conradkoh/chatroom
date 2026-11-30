/**
 * Opt-in: proves a room container runs as a non-root user, carries no leaked credential, publishes
 * its OpenCode port on loopback and ships the harness CLIs.
 *
 * Requires a local Docker engine and the `chatroom-breakout:dev` image. That image is built by
 * `pnpm --filter chatroom-cli breakout-image:build`, and this spec runs against that build.
 * Override with CHATROOM_BREAKOUT_IMAGE (e.g. a stock image for mechanics-only runs).
 * Run: CHATROOM_DOCKER_IT=1 pnpm --filter chatroom-cli test:integration
 */

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  BREAKOUT_OPENCODE_CONTAINER_PORT,
  ensureBreakoutContainer,
  resolvePublishedPort,
  type BreakoutContainerSpec,
} from './breakout-container-runtime.js';
import { buildBreakoutExecEnv } from './breakout-exec-env.js';
import { createDockerCli, DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';

const enabled = process.env.CHATROOM_DOCKER_IT === '1';
const IMAGE = process.env.CHATROOM_BREAKOUT_IMAGE ?? 'chatroom-breakout:dev';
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

  it('publishes the OpenCode port on loopback and ships the harness CLIs', async () => {
    await expect(ensureBreakoutContainer(docker, spec, () => undefined)).resolves.toEqual({
      ok: true,
    });

    const mapping = await docker.run(
      ['port', CONTAINER, `${BREAKOUT_OPENCODE_CONTAINER_PORT}/tcp`],
      { timeoutMs: DOCKER_TIMEOUT_MS.inspect }
    );
    expect(mapping.exitCode).toBe(0);
    expect(mapping.stdout.trim()).toMatch(/^127\.0\.0\.1:\d+$/);
    const mappedPort = Number(
      mapping.stdout.trim().slice(mapping.stdout.trim().lastIndexOf(':') + 1)
    );
    expect(await resolvePublishedPort(docker, CONTAINER, BREAKOUT_OPENCODE_CONTAINER_PORT)).toBe(
      mappedPort
    );

    const versions = await docker.run(
      ['exec', CONTAINER, 'sh', '-c', 'opencode --version && pi --version'],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
    );
    expect(versions.exitCode).toBe(0);
    expect(versions.stdout.trim().split('\n')).toHaveLength(2);
  });

  it('exposes exactly one credential and no ANTHROPIC_API_KEY to the exec process', async () => {
    const env = buildBreakoutExecEnv({
      sdkEnv: { ANTHROPIC_API_KEY: 'leak', CLAUDE_CODE_MAX_OUTPUT_TOKENS: '9000' },
      harness: 'claude-sdk',
      credentials: { anthropic: { kind: 'oauth_token', secret: SECRET, updatedAt: 1 } },
      breakoutSessionId: 'session-it',
      chatroomId: CHATROOM_ID,
      gatewayUrl: 'http://host.docker.internal:41000',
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
        'printf "%s\\n" "${ANTHROPIC_API_KEY-unset}" "${CLAUDE_CODE_OAUTH_TOKEN-unset}" "${CHATROOM_BREAKOUT_SESSION-unset}" "${CHATROOM_BREAKOUT_GATEWAY_URL-unset}"',
      ],
      { timeoutMs: DOCKER_TIMEOUT_MS.oneShot, env: { ...process.env, ...env.values } }
    );

    expect(probe.exitCode).toBe(0);
    const [apiKey, oauth, session, gatewayUrl] = probe.stdout.trim().split('\n');
    expect(apiKey).toBe('unset');
    expect(oauth).toBe(SECRET);
    expect(session).toBe('session-it');
    expect(gatewayUrl).toBe('http://host.docker.internal:41000');
  });

  it('keeps the secret out of the container configuration', async () => {
    const inspect = await docker.run(['container', 'inspect', CONTAINER], {
      timeoutMs: DOCKER_TIMEOUT_MS.inspect,
    });
    expect(inspect.exitCode).toBe(0);
    expect(inspect.stdout).not.toContain(SECRET);
    expect(inspect.stdout).not.toMatch(/ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN/);
  });

  describe('chatroom-exec-kill', () => {
    beforeAll(async () => {
      // Independent of the earlier cases: `ensure` is idempotent and leaves a running room alone.
      await expect(ensureBreakoutContainer(docker, spec, () => undefined)).resolves.toEqual({
        ok: true,
      });
    });

    /** Reads the pid the exec wrapper recorded, waiting for the container process to start. */
    async function waitForPidFile(execId: string): Promise<string> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        const read = await docker.run(
          ['exec', CONTAINER, 'cat', `/tmp/chatroom-exec/${execId}.pid`],
          { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
        );
        const pid = read.stdout.trim();
        if (read.exitCode === 0 && /^\d+$/.test(pid)) return pid;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`exec ${execId} never recorded a pid file`);
    }

    /** True while the pid is a live process in the container. */
    async function isAlive(pid: string): Promise<boolean> {
      const probe = await docker.run(['exec', CONTAINER, 'sh', '-c', `kill -0 ${pid}`], {
        timeoutMs: DOCKER_TIMEOUT_MS.oneShot,
      });
      return probe.exitCode === 0;
    }

    /** Polls `kill -0` for up to 5s; a signal is delivered asynchronously. */
    async function waitUntilDead(pid: string): Promise<boolean> {
      for (let attempt = 0; attempt < 50; attempt += 1) {
        if (!(await isAlive(pid))) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return false;
    }

    /** Starts a detached turn the way the launcher does, then returns its recorded pid. */
    async function startDetachedExec(execId: string): Promise<string> {
      const started = await docker.run(
        ['exec', '-d', CONTAINER, '/usr/local/bin/chatroom-exec', execId, '--', 'sleep', '30'],
        { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
      );
      expect(started.exitCode).toBe(0);
      return await waitForPidFile(execId);
    }

    async function killExec(args: readonly string[]): Promise<number | null> {
      const result = await docker.run(
        ['exec', CONTAINER, '/usr/local/bin/chatroom-exec-kill', ...args],
        { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
      );
      return result.exitCode;
    }

    it.each(['SIGTERM', 'SIGKILL', 'TERM'])(
      'terminates the in-container process on %s',
      async (signal) => {
        const execId = `kill-${signal.toLowerCase()}`;
        const pid = await startDetachedExec(execId);
        expect(await isAlive(pid)).toBe(true);

        expect(await killExec([execId, signal])).toBe(0);

        expect(await waitUntilDead(pid)).toBe(true);
        const leftover = await docker.run(
          ['exec', CONTAINER, 'sh', '-c', `test -f /tmp/chatroom-exec/${execId}.pid`],
          { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
        );
        expect(leftover.exitCode).not.toBe(0);
      }
    );

    it('terminates every recorded exec on --all', async () => {
      const first = await startDetachedExec('all-first');
      const second = await startDetachedExec('all-second');
      expect(await isAlive(first)).toBe(true);
      expect(await isAlive(second)).toBe(true);

      expect(await killExec(['--all'])).toBe(0);

      expect(await waitUntilDead(first)).toBe(true);
      expect(await waitUntilDead(second)).toBe(true);
      const leftover = await docker.run(
        ['exec', CONTAINER, 'sh', '-c', 'ls /tmp/chatroom-exec/*.pid 2>/dev/null | wc -l'],
        { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
      );
      expect(leftover.stdout.trim()).toBe('0');
    });

    it('ignores a non-numeric pid file', async () => {
      await docker.run(
        [
          'exec',
          CONTAINER,
          'sh',
          '-c',
          'mkdir -p /tmp/chatroom-exec && printf "not-a-pid\\n" > /tmp/chatroom-exec/junk.pid',
        ],
        { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
      );

      expect(await killExec(['junk', 'SIGTERM'])).toBe(0);

      const leftover = await docker.run(
        ['exec', CONTAINER, 'sh', '-c', 'test -f /tmp/chatroom-exec/junk.pid'],
        { timeoutMs: DOCKER_TIMEOUT_MS.oneShot }
      );
      expect(leftover.exitCode).not.toBe(0);
    });

    it('rejects an invalid exec id', async () => {
      expect(await killExec(['../escape'])).toBe(64);
    });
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
