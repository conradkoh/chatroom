/**
 * Where the breakout gateway listens, and the one listener per daemon.
 *
 * darwin/win32 bind loopback: containers reach it as `host.docker.internal`, which Docker resolves
 * to the host. Linux has no such name by default, so the gateway binds the Docker bridge gateway IP
 * and every container gets `--add-host host.docker.internal:host-gateway` at create time.
 *
 * A wildcard bind is refused: only room containers and the host itself may reach this port.
 */

import { BreakoutRuntimeError } from './breakout-errors.js';
import {
  startBreakoutGatewayServer,
  type BreakoutGatewayServerDeps,
  type BreakoutGatewayServerHandle,
} from './breakout-gateway-server.js';
import { DOCKER_TIMEOUT_MS, type DockerCli } from './docker-cli.js';

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isUsableIpv4(value: string): boolean {
  if (!IPV4.test(value)) return false;
  const octets = value.split('.').map(Number);
  return octets.every((octet) => octet >= 0 && octet <= 255) && value !== '0.0.0.0';
}

type InspectResult = {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

/** A successful inspect whose single output line is a usable IPv4 gateway. */
function isUsableBridgeInspect(result: InspectResult): boolean {
  return result.exitCode === 0 && !result.timedOut && isUsableIpv4(result.stdout.trim());
}

/** The bridge gateway, or a `BREAKOUT_GATEWAY_UNAVAILABLE` refusal naming why it is unusable. */
function readBridgeGateway(result: InspectResult): string {
  if (isUsableBridgeInspect(result)) return result.stdout.trim();
  throw new BreakoutRuntimeError(
    'BREAKOUT_GATEWAY_UNAVAILABLE',
    `Cannot resolve the Docker bridge gateway for the breakout gateway: ${
      result.stderr.trim() || result.stdout.trim() || 'no output'
    }. The host daemon is unreachable from room containers.`
  );
}

/**
 * Loopback on darwin/win32 (reachable from containers through host.docker.internal) and the
 * Docker bridge gateway IP on linux (containers resolve it through `--add-host`).
 */
// fallow-ignore-next-line unused-export
export async function resolveBreakoutGatewayBindHost(deps: {
  platform: NodeJS.Platform;
  docker: DockerCli;
}): Promise<string> {
  if (deps.platform !== 'linux') return '127.0.0.1';
  return readBridgeGateway(
    await deps.docker.run(
      ['network', 'inspect', 'bridge', '--format', '{{(index .IPAM.Config 0).Gateway}}'],
      { timeoutMs: DOCKER_TIMEOUT_MS.inspect }
    )
  );
}

export interface BreakoutGatewayRuntime {
  /** Idempotent: one listener per daemon; concurrent callers share the same start promise. */
  ensureStarted(): Promise<{ containerUrl: string }>;
  stop(): Promise<void>;
}

export function createBreakoutGatewayRuntime(deps: {
  docker: DockerCli;
  platform?: NodeJS.Platform;
  handoff: BreakoutGatewayServerDeps['handoff'];
  verifySession: BreakoutGatewayServerDeps['verifySession'];
  log?: (message: string) => void;
}): BreakoutGatewayRuntime {
  let starting: Promise<{ containerUrl: string }> | null = null;
  let handle: BreakoutGatewayServerHandle | null = null;

  const start = async (): Promise<{ containerUrl: string }> => {
    const bindHost = await resolveBreakoutGatewayBindHost({
      platform: deps.platform ?? process.platform,
      docker: deps.docker,
    });
    const server = await startBreakoutGatewayServer({
      bindHost,
      handoff: deps.handoff,
      verifySession: deps.verifySession,
      ...(deps.log ? { log: deps.log } : {}),
    });
    handle = server;
    return { containerUrl: `http://host.docker.internal:${server.port}` };
  };

  return {
    ensureStarted() {
      if (starting) return starting;
      // A failed start clears the memo, so the next resolution retries.
      starting = start().catch((error: unknown) => {
        starting = null;
        throw error;
      });
      return starting;
    },
    async stop() {
      const server = handle;
      starting = null;
      handle = null;
      if (server) await server.stop();
    },
  };
}
