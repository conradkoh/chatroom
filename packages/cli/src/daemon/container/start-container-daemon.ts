/**
 * The reduced chatroom daemon that runs inside an ephemeral machine.
 *
 * It reads its identity from the read-only credential file and the non-secret
 * environment, registers its own machine row, reports capabilities, marks
 * online, heartbeats, and marks offline on a stop. When the host mounted a
 * GitHub token, it copies that token into `GH_TOKEN` and `GITHUB_TOKEN` before
 * it starts any child, so `gh` and `git` inherit it. It never calls
 * `initDaemon`, never reads or writes `machine.json`, and starts no agent,
 * workspace, file, git, folder, local-web or outbox subsystem.
 */

import { ConvexHttpClient } from 'convex/browser';

import { ContainerIdentityError, readContainerIdentity } from './credential-file.js';
import type { ContainerIdentity } from './credential-file.js';
import { applyContainerGitHubToken } from './github-token.js';
import { runRegistrationLoop } from './registration.js';
import type { ContainerBackend, RegistrationOutcome } from './registration.js';
import { api } from '../../api.js';
import type { AgentHarness } from '../entry/daemon-types.js';
import { asConvexSessionId } from '../entry/daemon-types.js';

/** The only real adapter for the container registration port. */
function createConvexContainerBackend(client: ConvexHttpClient): ContainerBackend {
  return {
    async register(input) {
      return await client.mutation(api.machines.register, {
        sessionId: asConvexSessionId(input.sessionId),
        machineId: input.machineId,
        hostname: input.hostname,
        os: input.os,
        availableHarnesses: input.availableHarnesses as AgentHarness[],
        ...(input.fleetImage === undefined ? {} : { fleetImage: input.fleetImage }),
        ...(input.fleetCreatedAt === undefined ? {} : { fleetCreatedAt: input.fleetCreatedAt }),
      });
    },
    async markOnline(input) {
      return await client.mutation(api.machines.markDaemonOnline, {
        sessionId: asConvexSessionId(input.sessionId),
        machineId: input.machineId,
      });
    },
    async markOffline(input) {
      return await client.mutation(api.machines.markDaemonOffline, {
        sessionId: asConvexSessionId(input.sessionId),
        machineId: input.machineId,
      });
    },
    async refreshCapabilities(input) {
      return await client.mutation(api.machines.refreshCapabilities, {
        sessionId: asConvexSessionId(input.sessionId),
        machineId: input.machineId,
        availableHarnesses: input.availableHarnesses as AgentHarness[],
      });
    },
    async heartbeat(input) {
      return await client.mutation(api.machines.daemonHeartbeat, {
        sessionId: asConvexSessionId(input.sessionId),
        machineId: input.machineId,
      });
    },
  };
}

/** Resolve once when the process receives SIGTERM or SIGINT. */
function createStopSignal(): Promise<void> {
  return new Promise((resolve) => {
    process.once('SIGTERM', resolve);
    process.once('SIGINT', resolve);
  });
}

function reportOutcome(
  outcome: Exclude<RegistrationOutcome, 'stopped'>,
  setExitCode: (code: number) => void
): void {
  if (outcome === 'revoked') {
    console.error('❌ The machine credential was revoked. The machine stops and will not retry.');
    setExitCode(1);
    return;
  }
  console.error('❌ The machine is being deleted. The machine stops.');
  setExitCode(0);
}

function setDefaultExitCode(code: number): void {
  process.exitCode = code;
}

function reportTerminalOutcome(
  outcome: RegistrationOutcome,
  setExitCode: ((code: number) => void) | undefined
): void {
  if (outcome === 'stopped') return;
  reportOutcome(outcome, setExitCode ?? setDefaultExitCode);
}

function resolveIdentity(options: ContainerDaemonOptions): ContainerIdentity {
  const identity = options.identity ?? readContainerIdentity();
  if (identity === null) {
    throw new Error('The container daemon requires CHATROOM_MACHINE_CREDENTIAL_FILE.');
  }
  return identity;
}

/** A credential mount can lag a start by a moment. Retry that read for a
 * bounded time, then fail as before. */
const IDENTITY_RETRY_MS = 5_000;
const IDENTITY_RETRY_INTERVAL_MS = 100;

function shouldRetryIdentity(error: unknown, deadline: number): boolean {
  return error instanceof ContainerIdentityError && Date.now() < deadline;
}

async function readIdentityWhenReady(options: ContainerDaemonOptions): Promise<ContainerIdentity> {
  const deadline = Date.now() + IDENTITY_RETRY_MS;
  for (;;) {
    try {
      return resolveIdentity(options);
    } catch (error) {
      if (!shouldRetryIdentity(error, deadline)) throw error;
      await new Promise((resolve) => setTimeout(resolve, IDENTITY_RETRY_INTERVAL_MS));
    }
  }
}

function resolveBackend(
  override: ContainerBackend | undefined,
  identity: ContainerIdentity
): ContainerBackend {
  if (override !== undefined) return override;
  return createConvexContainerBackend(new ConvexHttpClient(identity.convexUrl));
}

export interface ContainerDaemonOptions {
  /** Override the identity that is normally read from the credential file. */
  identity?: ContainerIdentity;
  /** Override the Convex backend. Tests pass a fake backend. */
  backend?: ContainerBackend;
  /** Resolves when the process receives a stop request. */
  stopSignal?: Promise<void>;
  /** Expose the mounted GitHub token. Tests pass a no-op. */
  applyGitHubToken?: () => void;
  /** Set the process exit code. Tests capture the code instead. */
  setExitCode?: (code: number) => void;
}

/** Run the container daemon body. Returns after a stop or a terminal outcome. */
export async function startContainerDaemon(options: ContainerDaemonOptions = {}): Promise<void> {
  // Expose GitHub credentials before any child process can start. A missing
  // token is one warning on stderr; it never stops the daemon.
  (options.applyGitHubToken ?? applyContainerGitHubToken)();

  const identity = await readIdentityWhenReady(options);
  const outcome = await runRegistrationLoop({
    identity,
    backend: resolveBackend(options.backend, identity),
    hostname: `ephemeral-${identity.machineId}`,
    os: process.platform,
    stopSignal: options.stopSignal ?? createStopSignal(),
    warn: (message) => console.error(`⚠️  ${message}`),
  });

  reportTerminalOutcome(outcome, options.setExitCode);
}
