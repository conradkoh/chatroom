/**
 * Read-only credential and machine-ownership facts for `auth status` and
 * `machine daemon status`.
 *
 * Backend queries are bounded by a timeout so status never hangs on an
 * unreachable backend. A timeout yields `session: 'unavailable'`.
 */

import type { FunctionReturnType } from 'convex/server';

import type { AuthStatusDeps } from './deps.js';
import { api } from '../../api.js';
import type { MachineConfig } from '../../infrastructure/machine/types.js';

type SessionValidation = FunctionReturnType<typeof api.cliAuth.validateSession>;
type MachineOwnership = FunctionReturnType<typeof api.machines.getMachineOwnership>;

export type AuthStatusData = {
  authenticated: boolean;
  session: 'valid' | 'invalid' | 'unavailable' | 'not_authenticated';
  userId: string | null;
  userName: string | null;
  machineId: string | null;
  machineOwnership: 'owned' | 'owned_by_another_user' | 'not_registered' | 'unknown' | null;
  reason: string | null;
  /** Display facts shared by `auth status`. */
  cliVersion: string;
  authFilePath: string | null;
  createdAt: string | null;
  deviceName: string | null;
  machineHostname: string | null;
  availableHarnesses: readonly string[];
  ownershipError: string | null;
  loadError: string | null;
};

const DEFAULT_TIMEOUT_MS = 5_000;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function readAuthFilePath(deps: AuthStatusDeps): string | null {
  try {
    return deps.session.getAuthFilePath();
  } catch {
    return null;
  }
}

function readCliVersion(deps: AuthStatusDeps): string {
  try {
    return deps.getVersion();
  } catch {
    return 'unknown';
  }
}

function anonymousData(
  base: Pick<AuthStatusData, 'cliVersion' | 'authFilePath' | 'loadError'>
): AuthStatusData {
  return {
    authenticated: false,
    session: 'not_authenticated',
    userId: null,
    userName: null,
    machineId: null,
    machineOwnership: null,
    reason: null,
    cliVersion: base.cliVersion,
    authFilePath: base.authFilePath,
    createdAt: null,
    deviceName: null,
    machineHostname: null,
    availableHarnesses: [],
    ownershipError: null,
    loadError: base.loadError,
  };
}

async function readSession(
  deps: AuthStatusDeps,
  authData: NonNullable<Awaited<ReturnType<AuthStatusDeps['session']['loadAuthData']>>>,
  timeoutMs: number
): Promise<{ validation: SessionValidation | null; reason: string | null }> {
  try {
    const validation = await withTimeout(
      deps.backend.query(api.cliAuth.validateSession, { sessionId: authData.sessionId }),
      timeoutMs
    );
    return { validation: validation as SessionValidation, reason: null };
  } catch (error) {
    return { validation: null, reason: errorMessage(error) };
  }
}

async function readMachineConfig(deps: AuthStatusDeps): Promise<MachineConfig | null> {
  try {
    return await deps.loadMachineConfig();
  } catch {
    return null;
  }
}

// fallow-ignore-next-line complexity
export async function collectAuthStatusData(
  deps: AuthStatusDeps,
  options?: { timeoutMs?: number }
): Promise<AuthStatusData> {
  const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const cliVersion = readCliVersion(deps);
  const authFilePath = readAuthFilePath(deps);

  let authData: Awaited<ReturnType<AuthStatusDeps['session']['loadAuthData']>> = null;
  let loadError: string | null = null;
  try {
    authData = await deps.session.loadAuthData();
  } catch (error) {
    loadError = errorMessage(error);
  }
  if (loadError !== null) {
    return anonymousData({ cliVersion, authFilePath, loadError });
  }

  let authenticated = false;
  try {
    authenticated = (await deps.session.isAuthenticated()) && authData !== null;
  } catch {
    authenticated = false;
  }
  if (!authenticated || authData === null) {
    return anonymousData({ cliVersion, authFilePath, loadError: null });
  }

  const display = {
    cliVersion,
    authFilePath,
    createdAt: authData.createdAt,
    deviceName: authData.deviceName ?? null,
    loadError: null,
  };
  const { validation, reason: unavailableReason } = await readSession(deps, authData, timeoutMs);
  if (validation === null) {
    return {
      authenticated: true,
      session: 'unavailable',
      userId: null,
      userName: null,
      machineId: null,
      machineOwnership: null,
      reason: unavailableReason,
      ...display,
      machineHostname: null,
      availableHarnesses: [],
      ownershipError: null,
    };
  }

  const session = validation.valid ? ('valid' as const) : ('invalid' as const);
  const userId = validation.valid ? validation.userId : null;
  const userName = validation.valid ? (validation.userName ?? null) : null;
  const reason = validation.valid ? null : validation.reason;
  const machineConfig = await readMachineConfig(deps);
  if (machineConfig === null) {
    return {
      authenticated: true,
      session,
      userId,
      userName,
      machineId: null,
      machineOwnership: validation.valid ? 'not_registered' : null,
      reason,
      ...display,
      machineHostname: null,
      availableHarnesses: [],
      ownershipError: null,
    };
  }

  const machine = {
    machineId: machineConfig.machineId,
    machineHostname: machineConfig.hostname,
    availableHarnesses: machineConfig.availableHarnesses,
  };
  if (!validation.valid) {
    return {
      authenticated: true,
      session,
      userId,
      userName,
      reason,
      machineOwnership: 'unknown',
      ownershipError: 'session is not valid',
      ...display,
      ...machine,
    };
  }

  try {
    const ownership = (await withTimeout(
      deps.backend.query(api.machines.getMachineOwnership, {
        sessionId: authData.sessionId,
        machineId: machineConfig.machineId,
      }),
      timeoutMs
    )) as MachineOwnership;
    return {
      authenticated: true,
      session,
      userId,
      userName,
      reason,
      machineOwnership: ownership.state,
      ownershipError: null,
      ...display,
      ...machine,
    };
  } catch (error) {
    return {
      authenticated: true,
      session,
      userId,
      userName,
      reason,
      machineOwnership: 'unknown',
      ownershipError: errorMessage(error),
      ...display,
      ...machine,
    };
  }
}
