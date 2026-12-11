/**
 * The in-container registration loop.
 *
 * The reduced container daemon owns one machine row: it registers, reports
 * capabilities, marks itself online, heartbeats, and marks itself offline on a
 * stop. It starts no agent, workspace, file, git, task-inbox, local-web or
 * outbox stack, because a machine credential authorizes machine operations
 * only.
 *
 * The classification is the retry contract:
 *
 * - `NOT_AUTHENTICATED` and `NOT_AUTHORIZED_MACHINE` mean the credential is
 *   revoked or bound to another id. The loop stops and never retries.
 * - `MACHINE_DELETION_IN_PROGRESS` and `MACHINE_TYPE_CONFLICT` mean the row is
 *   being deleted or belongs to another kind. The loop stops.
 * - A network failure or an unknown failure is retryable with backoff.
 */

import type { ContainerIdentity } from './credential-file.js';
import { getConvexErrorCode, getErrorMessage } from '../../utils/convex-error.js';

export interface ContainerRegisterInput {
  sessionId: string;
  machineId: string;
  hostname: string;
  os: string;
  availableHarnesses: string[];
  fleetImage?: string;
  fleetCreatedAt?: number;
}

export interface ContainerBackend {
  register(input: ContainerRegisterInput): Promise<unknown>;
  markOnline(input: { sessionId: string; machineId: string }): Promise<unknown>;
  markOffline(input: { sessionId: string; machineId: string }): Promise<unknown>;
  refreshCapabilities(input: {
    sessionId: string;
    machineId: string;
    availableHarnesses: string[];
  }): Promise<unknown>;
  heartbeat(input: { sessionId: string; machineId: string }): Promise<unknown>;
}

export type TerminalReason = 'revoked' | 'deleting';
export type ContainerFailure = 'retry' | TerminalReason;
export type RegistrationOutcome = 'stopped' | TerminalReason;

/** Fixed heartbeat interval. The backend timeout is far longer. */
// fallow-ignore-next-line unused-export
export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
// fallow-ignore-next-line unused-export
export const BASE_RETRY_MS = 1_000;
// fallow-ignore-next-line unused-export
export const MAX_RETRY_MS = 60_000;

const REVOKED_CODES: ReadonlySet<string> = new Set(['NOT_AUTHENTICATED', 'NOT_AUTHORIZED_MACHINE']);
const DELETING_CODES: ReadonlySet<string> = new Set([
  'MACHINE_DELETION_IN_PROGRESS',
  'MACHINE_TYPE_CONFLICT',
]);

/** Classify one failed machine call. An unknown failure is retryable. */
// fallow-ignore-next-line unused-export
export function classifyContainerFailure(error: unknown): ContainerFailure {
  const code = getConvexErrorCode(error);
  if (code !== undefined) {
    if (REVOKED_CODES.has(code)) return 'revoked';
    if (DELETING_CODES.has(code)) return 'deleting';
  }
  return 'retry';
}

export interface RegistrationLoopDeps {
  identity: ContainerIdentity;
  backend: ContainerBackend;
  hostname: string;
  os: string;
  /** Resolves when the process receives a stop request. */
  stopSignal: Promise<void>;
  availableHarnesses?: readonly string[];
  warn?: (message: string) => void;
  heartbeatIntervalMs?: number;
  baseRetryMs?: number;
  maxRetryMs?: number;
}

/** Result of waiting for a delay or a stop, whichever comes first. */
type WaitOutcome = 'tick' | 'stop';

function retryDelay(attempt: number, baseMs: number, maxMs: number): number {
  return Math.min(baseMs * 2 ** Math.max(0, attempt - 1), maxMs);
}

/** Register, report capabilities and keep the row alive until stopped. */
// fallow-ignore-next-line complexity
export async function runRegistrationLoop(
  deps: RegistrationLoopDeps
): Promise<RegistrationOutcome> {
  const {
    identity,
    backend,
    hostname,
    os,
    stopSignal,
    availableHarnesses = [],
    warn = () => undefined,
    heartbeatIntervalMs = HEARTBEAT_INTERVAL_MS,
    baseRetryMs = BASE_RETRY_MS,
    maxRetryMs = MAX_RETRY_MS,
  } = deps;

  const base = { sessionId: identity.credential, machineId: identity.machineId };
  let online = false;
  let stopRequested = false;
  let attempt = 0;
  void stopSignal.then(() => {
    stopRequested = true;
  });

  async function wait(ms: number): Promise<WaitOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const delay = new Promise<WaitOutcome>((resolve) => {
      timer = setTimeout(() => resolve('tick'), ms);
    });
    const stopped = stopSignal.then((): WaitOutcome => 'stop');
    try {
      return await Promise.race([delay, stopped]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  async function markOffline(): Promise<void> {
    if (!online) return;
    try {
      await backend.markOffline(base);
    } catch (error) {
      warn(`Could not mark the machine offline: ${getErrorMessage(error)}`);
    }
  }

  for (;;) {
    if (stopRequested) return 'stopped';
    try {
      await backend.register({
        ...base,
        hostname,
        os,
        availableHarnesses: [...availableHarnesses],
        ...(identity.image === undefined ? {} : { fleetImage: identity.image }),
        ...(identity.createdAt === undefined ? {} : { fleetCreatedAt: identity.createdAt }),
      });
      await backend.markOnline(base);
      online = true;
      await backend.refreshCapabilities({ ...base, availableHarnesses: [...availableHarnesses] });
      break;
    } catch (error) {
      const failure = classifyContainerFailure(error);
      if (failure !== 'retry') return failure;
      attempt += 1;
      warn(`Machine registration failed (attempt ${attempt}): ${getErrorMessage(error)}`);
      if ((await wait(retryDelay(attempt, baseRetryMs, maxRetryMs))) === 'stop') {
        return 'stopped';
      }
    }
  }

  for (;;) {
    if ((await wait(heartbeatIntervalMs)) === 'stop') {
      await markOffline();
      return 'stopped';
    }
    try {
      await backend.heartbeat(base);
    } catch (error) {
      const failure = classifyContainerFailure(error);
      if (failure !== 'retry') return failure;
      warn(`Machine heartbeat failed: ${getErrorMessage(error)}`);
    }
  }
}
