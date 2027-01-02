/**
 * Daemon local-web health probe and readiness wait.
 *
 * Used by the status command, the supervisor, the background start, restart
 * and update commands. `GET /health` answers with the daemon version and PID;
 * the supervisor treats `pid === workerPid` as worker readiness.
 */

import {
  LOCAL_WEB_HEALTH_SERVICE,
  healthUrlFor,
  parseLocalWebHealth,
} from '@workspace/shared/domain/daemon-lifecycle';
import type { DaemonHealthView } from '@workspace/shared/domain/daemon-lifecycle';

export type DaemonHealthProbeResult = DaemonHealthView;

const DEFAULT_PROBE_TIMEOUT_MS = 2_000;
const DEFAULT_POLL_MS = 100;

function unreachableHealth(): DaemonHealthView {
  return { reachable: false, serviceMatched: false, version: null, pid: null };
}

function unreadableHealth(): DaemonHealthView {
  return { reachable: true, serviceMatched: false, version: null, pid: null };
}

// fallow-ignore-next-line complexity
async function probeHealthUrl(
  url: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<DaemonHealthView> {
  let response: Response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    return unreachableHealth();
  }
  if (!response.ok) return unreadableHealth();
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return unreadableHealth();
  }
  const body = parseLocalWebHealth(payload);
  if (body === null) return unreadableHealth();
  return {
    reachable: true,
    serviceMatched: body.service === LOCAL_WEB_HEALTH_SERVICE,
    version: body.version ?? null,
    pid: body.pid ?? null,
  };
}

// fallow-ignore-next-line complexity
export async function probeDaemonHealth(
  daemonUrl: string,
  options?: { timeoutMs?: number; fetchImpl?: typeof fetch }
): Promise<DaemonHealthProbeResult> {
  const url = healthUrlFor(daemonUrl);
  if (url === null) return unreachableHealth();
  return probeHealthUrl(
    url,
    options?.fetchImpl ?? fetch,
    options?.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS
  );
}

export type WaitForWorkerHealthInput = {
  url: string;
  workerPid: number;
  timeoutMs: number;
  pollMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** Poll one health URL until it answers with the worker's PID, or time runs out. */
// fallow-ignore-next-line complexity
export async function waitForWorkerHealth(input: WaitForWorkerHealthInput): Promise<boolean> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const now = input.now ?? Date.now;
  const sleep =
    input.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = input.pollMs ?? DEFAULT_POLL_MS;
  const deadline = now() + input.timeoutMs;
  for (;;) {
    const remaining = Math.max(1, deadline - now());
    const health = await probeHealthUrl(input.url, fetchImpl, remaining);
    if (health.reachable && health.serviceMatched && health.pid === input.workerPid) return true;
    if (now() >= deadline) return false;
    await sleep(Math.min(pollMs, Math.max(1, deadline - now())));
  }
}
