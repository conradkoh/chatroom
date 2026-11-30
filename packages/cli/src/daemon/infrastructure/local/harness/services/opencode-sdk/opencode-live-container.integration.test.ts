/**
 * Opt-in live: proves one real OpenCode Go turn runs in a room container with a real key.
 *
 * Requires a local Docker engine, the `chatroom-breakout:dev` image
 * (`pnpm --filter chatroom-cli breakout-image:build`) and a real OpenCode API key. Skipped unless
 * both CHATROOM_OPENCODE_LIVE=1 and OPENCODE_API_KEY are set, so the default suite and a plain
 * integration run stay green without a key.
 *
 * Run: CHATROOM_OPENCODE_LIVE=1 OPENCODE_API_KEY=sk-... pnpm --filter chatroom-cli test:integration
 * Model override: CHATROOM_OPENCODE_LIVE_MODEL (default `opencode-go/deepseek-v4-flash`).
 */

import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { OpenCode } from '@opencode/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { OPENCODE_COMMAND } from './binary-agent-service.js';
import { ensureLocation } from './ensure-location.js';
import { serverAuthHeaders, toHostBaseUrl, waitForListeningUrl } from './parse-listening-url.js';
import {
  startSessionEventForwarder,
  type SessionEventForwarderClient,
} from './session-event-forwarder.js';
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
import type { TurnCompletionResult } from '../turn-completion.js';

const API_KEY = process.env.OPENCODE_API_KEY ?? '';
const enabled = process.env.CHATROOM_OPENCODE_LIVE === '1' && API_KEY.length > 0;
const IMAGE = process.env.CHATROOM_BREAKOUT_IMAGE ?? 'chatroom-breakout:dev';
/** `provider/model`, split below; the room's own catalog names the model, not the host's. */
const MODEL = process.env.CHATROOM_OPENCODE_LIVE_MODEL ?? 'opencode-go/deepseek-v4-flash';
const TURN_TIMEOUT_MS = 180_000;
const CHATROOM_ID = `itlive${Date.now().toString(36)}`;
const CONTAINER = `chatroom-breakout-${CHATROOM_ID}`;
const HOME_VOLUME = `chatroom-breakout-${CHATROOM_ID}-home`;
const PROMPT = 'Reply with exactly three words.';

describe.skipIf(!enabled)(
  'live OpenCode Go turn inside the room container (Docker + real key)',
  () => {
    let docker: DockerCli;
    let workspace: string;
    let target: BreakoutExecTarget;

    beforeAll(async () => {
      docker = createDockerCli();
      workspace = await fs.mkdtemp(join(tmpdir(), 'opencode-live-it-'));
      const spec: BreakoutContainerSpec = {
        chatroomId: CHATROOM_ID,
        containerName: CONTAINER,
        imageRef: IMAGE,
        hostWorkspaceDir: workspace,
        homeVolume: HOME_VOLUME,
        machineId: 'it-live-machine',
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
        credentials: { opencode: { kind: 'api_key', secret: API_KEY, updatedAt: 1 } },
        breakoutSessionId: 'session-live-it',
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
      await docker.run(['volume', 'rm', '-f', HOME_VOLUME], {
        timeoutMs: DOCKER_TIMEOUT_MS.volume,
      });
      await fs.rm(workspace, { recursive: true, force: true });
    });

    it('answers one prompt with the real key the exec env injects', async () => {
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

      try {
        const { url, password } = await waitForListeningUrl(child, { timeoutMs: 60_000 });
        const baseUrl = toHostBaseUrl(url, await target.opencodeHostPort());
        const headers = serverAuthHeaders(password);
        const client = OpenCode.make({ baseUrl, ...(headers ? { headers } : {}) });
        await ensureLocation(client, '/workspace');

        const [providerID, modelID] = MODEL.split('/');
        if (!providerID || !modelID) {
          throw new Error(`CHATROOM_OPENCODE_LIVE_MODEL must be provider/model, got ${MODEL}`);
        }

        const created = await client.session.create({
          agent: 'build',
          model: { providerID, id: modelID },
          location: { directory: '/workspace' },
        });

        // The same event forwarder a room turn consumes; its assistant text is the evidence.
        // Its log lines go to a discarding sink so the test output stays readable.
        const discard = new Writable({
          write(_chunk, _encoding, callback) {
            callback();
          },
        });
        const chunks: string[] = [];
        const forwarder = startSessionEventForwarder(client as SessionEventForwarderClient, {
          sessionId: created.id,
          role: 'live-it',
          target: discard,
          errorTarget: discard,
          onAssistantText: (text) => chunks.push(text),
        });
        const turnResult = new Promise<TurnCompletionResult>((resolve) =>
          forwarder.onTurnResult(resolve)
        );

        await client.session.prompt({ sessionID: created.id, text: PROMPT });
        const result = await Promise.race([
          turnResult,
          new Promise<never>((_, reject) =>
            setTimeout(
              () => reject(new Error(`no turn result within ${TURN_TIMEOUT_MS}ms`)),
              TURN_TIMEOUT_MS
            )
          ),
        ]);
        forwarder.stop();

        expect(result.status).toBe('completed');
        expect(chunks.join('').trim().length).toBeGreaterThan(0);
      } finally {
        child.kill('SIGTERM');
      }
    });
  }
);
