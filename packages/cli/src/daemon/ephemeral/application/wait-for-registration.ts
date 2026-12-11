/**
 * Observe the in-machine registration from the host.
 *
 * `create` reports success only after the machine daemon has registered and
 * marked itself online. This module owns the deadline and the poll interval;
 * the port is what tests substitute. The real adapter reads the owner's
 * `machines.getDaemonStatus`, so the observation uses the host session, never
 * the machine credential.
 */

import type { ConvexHttpClient } from 'convex/browser';
import type { SessionId } from 'convex-helpers/server/sessions';

import { api } from '../../../api.js';
import { asConvexSessionId } from '../../entry/daemon-types.js';
import { FleetCauseError } from '../runtime/errors.js';

export const REGISTRATION_TIMEOUT_MS = 60_000;
// fallow-ignore-next-line unused-export
export const REGISTRATION_POLL_MS = 500;

export interface RegistrationProbe {
  /** True when the backend reports the machine row as online. */
  isConnected(machineId: string): Promise<boolean>;
  /** True when the owner still has a machine row with this id. */
  machineExists(machineId: string): Promise<boolean>;
}

export interface WaitForRegistrationOptions {
  timeoutMs?: number;
  pollIntervalMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** One readable duration for the timeout message. Whole seconds, rounded up. */
function describeTimeout(timeoutMs: number): string {
  const seconds = Math.ceil(timeoutMs / 1000);
  return seconds === 1 ? '1 second' : `${seconds} seconds`;
}

/** Poll until the machine is online or the deadline passes. */
// fallow-ignore-next-line complexity
export async function waitForRegistration(
  probe: RegistrationProbe,
  machineId: string,
  options: WaitForRegistrationOptions = {}
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? REGISTRATION_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? REGISTRATION_POLL_MS;
  const now = options.now ?? (() => Date.now());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + timeoutMs;

  for (;;) {
    if (await probe.isConnected(machineId)) return;
    if (now() >= deadline) {
      throw new FleetCauseError(
        'registration-timeout',
        `The machine did not register within ${describeTimeout(timeoutMs)}.`,
        [
          'Run: chatroom ephemeral machine list',
          'Check the fleet log for the container daemon output.',
          'Run: pnpm --filter chatroom-cli proof:ephemeral-auth',
        ]
      );
    }
    await sleep(pollIntervalMs);
  }
}

export interface ConvexRegistrationProbeDeps {
  getSessionId: () => Promise<SessionId | null>;
  getClient: () => Promise<ConvexHttpClient>;
}

/** The only real registration probe. */
export function createConvexRegistrationProbe(
  deps: ConvexRegistrationProbeDeps
): RegistrationProbe {
  return {
    async isConnected(machineId) {
      const sessionId = await deps.getSessionId();
      if (sessionId === null) return false;
      const client = await deps.getClient();
      const result = await client.query(api.machines.getDaemonStatus, {
        sessionId: asConvexSessionId(sessionId),
        machineId,
      });
      return result.connected;
    },
    async machineExists(machineId) {
      const sessionId = await deps.getSessionId();
      if (sessionId === null) return true;
      try {
        const client = await deps.getClient();
        const result = await client.query(api.machines.getUserMachines, {
          sessionId: asConvexSessionId(sessionId),
        });
        return result.machines.some((machine) => machine.machineId === machineId);
      } catch {
        // The observation failed. Do not claim the row is missing.
        return true;
      }
    },
  };
}
